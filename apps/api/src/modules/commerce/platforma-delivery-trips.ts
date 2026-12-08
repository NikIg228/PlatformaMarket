import { ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma, type PlatformaDeliveryTrip, type PlatformaTestBookingIssue } from "@prisma/client";
import { createHash } from "node:crypto";
import { orderProposalSnapshotSchema, platformaDeliveryTrips, platformaTestTariffSchema, type OrderProposalDraft } from "@marketplace/schemas";
import { MockPaymentAdapter } from "../payments/adapters/mock-payment.adapter";
import { lockInventoryBalances, assertShipmentLotsUsable } from "../inventory/lot-eligibility";
import { manualInvoiceHoldEnd } from "../inventory/manual-invoice-reservation";
import type { Order } from "./order-workflow.service";
import { proposalFingerprint } from "./order-proposal-rules";

type Trip = ReturnType<typeof platformaDeliveryTrips>[number];
type Basis = Pick<Order, "id" | "agreedProposalSnapshot" | "commerceDataset" | "paymentStatus" | "status" | "manualInvoiceDueAt" | "manualReviewUntil" | "manualReserveReleasedAt" | "manualInvoiceDocumentId">;
type Coverage = { id: string; paidPartQuantity: Prisma.Decimal }[];
export const platformaTestPayment = new MockPaymentAdapter();
export const platformaTestPaymentContext = { providerId: "test-platforma", providerCode: "MOCK", capabilities: {} };
const closed = ["CANCELLED", "REJECTED", "RETURN_DISPUTE", "DELIVERED"];

export function platformaTestEnabled(order: { commerceDataset: string }) {
  if (process.env.NODE_ENV !== "test" || process.env.PAYMENT_PROVIDER_MODE !== "mock" ||
      process.env.PLATFORMA_TEST_CARRIER !== "true" || order.commerceDataset !== "TEST") return false;
  try {
    const db = new URL(process.env.DATABASE_URL ?? "");
    return ["postgresql:", "postgres:"].includes(db.protocol) && db.port === "5432" && db.search === "?schema=public" &&
      ["127.0.0.1", "localhost"].includes(db.hostname) && (db.pathname === "/dentmarket_audit_20260914" ||
      (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted" && db.pathname === "/marketplace"));
  } catch { return false; }
}

export function platformaQuoteFingerprint(draft: OrderProposalDraft) {
  return createHash("sha256").update(proposalFingerprint(draft)).digest("hex");
}

export async function resolveTestPlatformaQuote(tx: Prisma.TransactionClient, order: Pick<Order, "id" | "commerceDataset">,
  draft: OrderProposalDraft, now: Date) {
  if (draft.delivery.method !== "PLATFORMA" || !platformaTestEnabled(order))
    throw new ConflictException("Подтверждённая гарантия окончательной цены перевозчика недоступна.");
  const quote = await tx.platformaTestDeliveryQuote.findFirst({ where: { id: draft.delivery.quoteId, supplierOrderId: order.id } });
  if (!quote || quote.fingerprint !== platformaQuoteFingerprint(draft) || quote.guaranteedUntil <= now)
    throw new ConflictException("Гарантия цены должна покрывать согласованные параметры и срок оплаты.");
  const tariff = platformaTestTariffSchema.safeParse(quote.tariff);
  if (!tariff.success || tariff.data.schedule.kind !== "TWO" || quote.guaranteedUntil <= new Date(tariff.data.schedule.secondReadyAt))
    throw new ConflictException("Гарантия цены должна покрывать оба срока отправления.");
  const validPayee = await tx.organizationCapability.findUnique({ where: { organizationId_capability: { organizationId: quote.recipientOrgId, capability: "MARKETPLACE_OPERATOR" } }, select: { organizationId: true } });
  if (!validPayee) throw new ConflictException("Получатель доставки Platforma недоступен.");
  return { ...quote, tariff: tariff.data };
}

export function agreedPlatformaPlan(snapshot: unknown) {
  const result = orderProposalSnapshotSchema.safeParse(snapshot);
  if (!result.success || result.data.proposal.delivery.method !== "PLATFORMA" || !result.data.platformaTariff || !result.data.deliveryValidUntil) return null;
  return { trips: platformaDeliveryTrips(result.data), tariff: result.data.platformaTariff, quoteId: result.data.proposal.delivery.quoteId,
    guaranteedUntil: new Date(result.data.deliveryValidUntil) };
}

export function isPlatformaTestShipment(order: Pick<Basis, "agreedProposalSnapshot">, shipment: { method: string; deliveryTripNumber: number | null }) {
  return shipment.method === "MARKETPLACE_LOGISTICS" && shipment.deliveryTripNumber !== null && Boolean(agreedPlatformaPlan(order.agreedProposalSnapshot));
}

export function canCancelPlatformaDelivery(row: { paidAt: Date | null; refundedAt: Date | null; bookingIssue: PlatformaTestBookingIssue | null; carrierRequest: { status: string } | null }) {
  return Boolean(row.paidAt && !row.refundedAt && row.bookingIssue !== "RESPONSE_UNKNOWN" && (!row.carrierRequest || row.carrierRequest.status === "BOOKED"));
}

function goodsPaid(order: Basis, items: Coverage, trip: Trip) {
  return order.paymentStatus === "PAID" || (order.paymentStatus === "UNPAID" && trip.number === 1 && trip.items.length > 0 &&
    trip.items.every(line => items.some(item => item.id === line.itemId && item.paidPartQuantity.gte(line.quantity))));
}

function blocked(order: Basis, plan: NonNullable<ReturnType<typeof agreedPlatformaPlan>>, covered: boolean, now: Date) {
  const holdEnd = manualInvoiceHoldEnd(order);
  return !platformaTestEnabled(order) || closed.includes(order.status) || plan.guaranteedUntil <= now || !holdEnd ||
    (!covered && Boolean(order.manualReserveReleasedAt || holdEnd <= now));
}

export async function platformaDeliveryProgress(tx: Prisma.TransactionClient, order: Basis & { items: Coverage }) {
  const plan = agreedPlatformaPlan(order.agreedProposalSnapshot);
  if (!plan) return undefined;
  const [quote, rows] = await Promise.all([tx.platformaTestDeliveryQuote.findFirst({ where: { id: plan.quoteId, supplierOrderId: order.id } }),
    tx.platformaDeliveryTrip.findMany({ where: { supplierOrderId: order.id, quoteId: plan.quoteId }, include: { carrierRequest: true } })]);
  const recipient = quote && await tx.organization.findUnique({ where: { id: quote.recipientOrgId }, select: { displayName: true } });
  return { recipientName: recipient?.displayName ?? "Platforma", enabled: platformaTestEnabled(order), trips: plan.trips.map(trip => {
    const row = rows.find(value => value.number === trip.number);
    const covered = goodsPaid(order, order.items, trip);
    const enabled = platformaTestEnabled(order);
    return { number: trip.number, deliveryPaid: Boolean(row?.paidAt), goodsPaid: covered, ready: Boolean(row?.readyAt),
      carrierRequest: row?.bookingIssue ? null : row?.carrierRequest?.externalId ?? null,
      carrierStatus: row?.bookingIssue ? null : row?.carrierRequest?.status ?? null,
      bookingIssue: row?.refundedAt ? null : row?.bookingIssue ?? null,
      canCancel: enabled && !closed.includes(order.status) && Boolean(row && canCancelPlatformaDelivery(row)),
      refund: row?.refundedAt && row.refundReference ? { reference: row.refundReference, amountMinor: row.amountMinor.toString(), refundedAt: row.refundedAt.toISOString() } : null,
      blocked: Boolean(row?.refundedAt) || !quote || blocked(order, plan, covered, new Date()) };
  }) };
}

/** Local test payment only. The order lock serializes payment, readiness and cancellation. */
export async function changePlatformaTrip(tx: Prisma.TransactionClient, order: Order, number: 1 | 2, action: "PAY_PLATFORM_DELIVERY" | "READY_PLATFORM_DELIVERY", now: Date) {
  const plan = agreedPlatformaPlan(order.agreedProposalSnapshot);
  const trip = plan?.trips.find(value => value.number === number);
  if (!trip || !plan || !platformaTestEnabled(order)) throw new NotFoundException("Тестовая доставка недоступна.");
  const covered = goodsPaid(order, order.items, trip);
  if (blocked(order, plan, covered, now) || !order.manualInvoiceDocumentId || order.paymentAllocation)
    throw new ConflictException("Счёт или гарантия доставки истекли. Сначала проверьте условия партии.");
  if (await tx.orderManualReturn.count({ where: { supplierOrderId: order.id, kind: "CANCELLATION", status: { not: "REJECTED" } } }))
    throw new ConflictException("Доставка приостановлена на время рассмотрения отмены.");
  const row = await tx.platformaDeliveryTrip.upsert({ where: { supplierOrderId_number: { supplierOrderId: order.id, number } }, update: {},
    create: { supplierOrderId: order.id, quoteId: plan.quoteId, number, amountMinor: trip.deliveryAmountMinor } });
  if (row.quoteId !== plan.quoteId || !row.amountMinor.eq(trip.deliveryAmountMinor)) throw new ConflictException("Расчёт доставки изменился.");
  if (row.refundedAt) throw new ConflictException("Доставка этой партии отменена.");
  if (action === "READY_PLATFORM_DELIVERY" && !row.readyAt)
    await tx.platformaDeliveryTrip.update({ where: { id: row.id }, data: { readyAt: now } });
  if (action === "PAY_PLATFORM_DELIVERY" && !row.paidAt) {
    const receipt = await platformaTestPayment.capture(platformaTestPaymentContext, {
      paymentIntentId: row.id, amountMinor: trip.deliveryAmountMinor, currency: order.currency, idempotencyKey: `platforma-delivery:${row.id}`,
    });
    if (receipt.status !== "SUCCEEDED") throw new ConflictException("Тестовая оплата доставки не подтверждена.");
    await tx.platformaDeliveryTrip.update({ where: { id: row.id }, data: { paidAt: now, paymentReference: receipt.externalId } });
  }
}

async function reportBookingIssue(tx: Prisma.TransactionClient, order: Pick<Order, "id" | "orderNumber" | "buyerOrganizationId" | "supplierOrganizationId" | "checkoutId">,
  row: PlatformaDeliveryTrip, bookingIssue: PlatformaTestBookingIssue, operatorId: string) {
  const { cart } = await tx.checkout.findUniqueOrThrow({ where: { id: order.checkoutId }, select: { cart: { select: { createdById: true } } } });
  if (!cart.createdById) throw new ConflictException("Для тестовой сверки требуется автор корзины.");
  const ticket = await tx.supportTicket.create({ data: { number: `PLATFORMA-BOOKING-${row.id}`, category: "DELIVERY", priority: "HIGH",
    organizationId: order.buyerOrganizationId, requesterId: cart.createdById, subject: `Проблема доставки по заказу ${order.orderNumber}, партия ${row.number}`,
    description: bookingIssue === "REJECTED" ? "Тестовый перевозчик отклонил заявку. Согласуйте дальнейшие действия со сторонами."
      : "Тестовый перевозчик не подтвердил результат. Сначала проверьте заявку по исходному ключу.",
  } });
  await tx.supportLink.create({ data: { ticketId: ticket.id, entityType: "SupplierOrder", entityId: order.id, label: order.orderNumber } });
  await tx.outboxEvent.create({ data: { aggregateType: "SupportTicket", aggregateId: ticket.id, eventType: "SupportTicketCreated",
    payload: { ticketId: ticket.id, orderId: order.id, buyerOrganizationId: order.buyerOrganizationId, supportOrganizationId: operatorId } } });
  await tx.platformaDeliveryTrip.update({ where: { id: row.id }, data: { bookingIssue } });
}

function bookingFault(faults: Prisma.JsonValue, number: number) {
  if (!faults || typeof faults !== "object" || Array.isArray(faults)) return null;
  return faults[String(number)];
}

/** Lookup and retry are serialized by the supplier-order lock. Only the fixture simulates an authoritative lookup. */
export async function bookPlatformaTrips(tx: Prisma.TransactionClient, orderId: string, now: Date, reconcile?: 1 | 2) {
  const order = await tx.supplierOrder.findUniqueOrThrow({ where: { id: orderId }, include: { items: { include: { reservation: true } } } });
  const plan = agreedPlatformaPlan(order.agreedProposalSnapshot);
  if (!plan || !platformaTestEnabled(order) || closed.includes(order.status)) return;
  if (!reconcile && plan.guaranteedUntil <= now) return;
  if (await tx.orderManualReturn.count({ where: { supplierOrderId: order.id, kind: "CANCELLATION", status: { not: "REJECTED" } } })) return;
  const rows = await tx.platformaDeliveryTrip.findMany({ where: { supplierOrderId: order.id, quoteId: plan.quoteId, paidAt: { not: null }, refundedAt: null,
    readyAt: { not: null }, ...(reconcile ? { number: reconcile, bookingIssue: "RESPONSE_UNKNOWN" }
      : { bookingIssue: null, carrierRequest: { is: null } }) }, orderBy: { number: "asc" } });
  if (!rows.length) return;
  const quote = await tx.platformaTestDeliveryQuote.findFirst({ where: { id: plan.quoteId, supplierOrderId: order.id },
    select: { bookingFaults: true, recipientOrgId: true } });
  if (!quote) return;
  await lockInventoryBalances(tx, order.items.flatMap(item => item.reservation ? [item.reservation.inventoryBalanceId] : []));
  for (const row of rows) {
    const trip = plan.trips.find(value => value.number === row.number);
    if (!trip || !row.paymentReference || !row.amountMinor.eq(trip.deliveryAmountMinor) || !goodsPaid(order, order.items, trip)) continue;
    const externalId = `TEST-${plan.tariff.provider}-${row.id}`;
    const existing = reconcile ? await tx.platformaTestCarrierRequest.findUnique({ where: { externalId } }) : null;
    if (existing && (existing.tripId !== row.id || existing.provider !== plan.tariff.provider || existing.status !== "BOOKED")) continue;
    if (!existing && plan.guaranteedUntil <= now) {
      // An authoritative negative lookup allows cancellation once the agreed quote can no longer be used.
      await tx.platformaDeliveryTrip.update({ where: { id: row.id }, data: { bookingIssue: "NOT_BOOKED" } });
      return { tripNumber: trip.number, bookingIssue: "NOT_BOOKED" };
    }
    const items = order.items.filter(item => trip.items.some(line => line.itemId === item.id));
    const warehouseId = trip.items[0]?.warehouseId;
    if (!warehouseId || items.length !== trip.items.length || !await tx.warehouse.findFirst({ where: { id: warehouseId, supplierOrganizationId: order.supplierOrganizationId, status: "ACTIVE" }, select: { id: true } })) continue;
    try { await assertShipmentLotsUsable(tx, order.supplierOrganizationId, items); }
    catch (error) { if (error instanceof ConflictException) continue; throw error; }

    const fault = reconcile ? null : bookingFault(quote.bookingFaults, row.number);
    if (!existing && fault !== "REJECTED" && fault !== "UNAVAILABLE") {
      await tx.platformaTestCarrierRequest.create({ data: { tripId: row.id, externalId, provider: plan.tariff.provider,
        request: { number: trip.number, destination: trip.destination, amountMinor: trip.deliveryAmountMinor, currency: order.currency,
          items: trip.items.map(line => ({ itemId: line.itemId, quantity: line.quantity })) } } });
    }
    if (fault === "REJECTED" || fault === "UNAVAILABLE" || fault === "LOST_RESPONSE") {
      await reportBookingIssue(tx, order, row, fault === "REJECTED" ? "REJECTED" : "RESPONSE_UNKNOWN", quote.recipientOrgId);
      continue;
    }
    const clinic = await tx.organization.findUniqueOrThrow({ where: { id: order.buyerOrganizationId }, select: { displayName: true } });
    const shipment = await tx.shipment.create({ data: { supplierOrderId: order.id, warehouseId, shipmentNumber: externalId, deliveryTripNumber: trip.number,
      method: "MARKETPLACE_LOGISTICS", carrierName: plan.tariff.provider, trackingNumber: externalId, status: "READY", recipientName: clinic.displayName,
      destinationAddress: { line1: trip.destination }, deliveryWindowStart: new Date(trip.readyAt),
      items: { create: trip.items.map(line => ({ supplierOrderItemId: line.itemId, quantity: line.quantity })) },
      fulfillmentSteps: { create: { type: "DELIVERY", sequence: 1 } } } });
    const evidence = { orderId: order.id, tripNumber: trip.number, shipmentId: shipment.id, externalId, mode: "TEST" };
    await tx.auditLog.create({ data: { actorId: null, organizationId: order.supplierOrganizationId, action: "platforma.delivery.test_booked",
      entityType: "PlatformaDeliveryTrip", entityId: row.id, after: evidence } });
    await tx.outboxEvent.create({ data: { aggregateType: "Shipment", aggregateId: shipment.id, eventType: "ShipmentCreated",
      payload: { ...evidence, supplierOrderId: order.id, buyerOrganizationId: order.buyerOrganizationId, supplierOrganizationId: order.supplierOrganizationId } } });
    if (reconcile) {
      await tx.platformaDeliveryTrip.update({ where: { id: row.id }, data: { bookingIssue: null } });
      return { tripNumber: trip.number, carrierRequest: externalId, reusedCarrierRequest: Boolean(existing) };
    }
  }
}
