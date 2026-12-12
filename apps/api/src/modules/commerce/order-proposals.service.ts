import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { orderProposalBaselineSchema, orderProposalCommandSchema, orderProposalSnapshotSchema, orderProposalsResponseSchema,
  unagreedClosedReturnStatuses, type OrderProposalCommand, type OrderProposalResult } from "@marketplace/schemas";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { AccessControlService } from "../access-control/access-control.service";
import { MarketplaceAgreementsService } from "../agreements/marketplace-agreements.service";
import { ComplianceService } from "../compliance/compliance.service";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";
import { proposalBaseline, proposalOrderInclude, resolveProposalSnapshot, type ProposalOrder } from "./order-proposal-data";
import { assertProposalActive, assertProposalUnpaid, proposalFingerprint, proposalLifetimeMs } from "./order-proposal-rules";
import { applyAcceptedProposal } from "./order-proposal-acceptance";
import { orderReservationState } from "../inventory/reservation-lifecycle";
import { manualInvoiceHoldEnd } from "../inventory/manual-invoice-reservation";
import { consumeOrderStock } from "./manual-order-stock";
import { manualPaymentSummary } from "./manual-payment-rules";
import { supplierOrderPayableMinor } from "./order-proposal-payment";
import { lockInventoryBalances } from "../inventory/lot-eligibility";

function lateFulfillmentBudget(order: ProposalOrder) {
  if (!manualInvoiceHoldEnd(order) || !order.manualReserveReleasedAt || order.paymentStatus !== "UNPAID" || order.status !== "AWAITING_PAYMENT" ||
    order.paymentAllocation || order.checkout.paymentIntent || order.shipments.some(shipment => shipment.status !== "CANCELLED") || order.items.some(item => item.paidPartQuantity.gt(0)) || order.transferClaims.some(claim => claim.status !== "CONFIRMED")) return null;
  const budget = new Prisma.Decimal(manualPaymentSummary(supplierOrderPayableMinor(order), order.transferClaims).confirmedAmountMinor);
  return budget.gt(0) ? budget : null;
}

function assertCovered(amount: string, budget: Prisma.Decimal | null) {
  if (budget && (budget.lt(amount) || new Prisma.Decimal(amount).lte(0)))
    throw new ConflictException("Предлагаемая сумма должна быть положительной и полностью покрытой подтверждённым переводом.");
}

async function assertLatePrices(tx: Prisma.TransactionClient, snapshot: ReturnType<typeof orderProposalSnapshotSchema.parse>, now: Date) {
  const ids = [...new Set(snapshot.proposal.lines.filter(line => !line.giftForLineId && new Prisma.Decimal(line.quantity).gt(0)).map(line => line.offerId))];
  const prices = await tx.offerPrice.findMany({ where: { offerId: { in: ids }, status: "ACTIVE", validFrom: { lte: now }, freshnessExpiresAt: { gt: now },
    OR: [{ validTo: null }, { validTo: { gt: now } }] }, distinct: ["offerId"], select: { offerId: true } });
  if (prices.length !== ids.length) throw new ConflictException("Подтвердите актуальные цены предложений перед согласованием позднего перевода.");
}

@Injectable()
export class OrderProposalsService {
  constructor(private readonly prisma: PrismaService, private readonly access: AccessControlService, private readonly agreements: MarketplaceAgreementsService,
    private readonly compliance: ComplianceService) {}

  private async visible(id: string, context: SupplierActorContext) {
    if (!context.actorId || !context.organizationId) throw new ForbiddenException("Требуется активная организация");
    const allowed = await this.access.hasAll(context.actorId, context.organizationId, ["order.confirm"]) ||
      await this.access.hasAll(context.actorId, context.organizationId, ["order.approve"]) ||
      await this.access.hasAll(context.actorId, context.organizationId, ["order.create"]);
    if (!allowed) throw new ForbiddenException("Нет права работать с заказами");
    const order = await this.prisma.supplierOrder.findFirst({ where: { id, OR: [{ supplierOrganizationId: context.organizationId }, { buyerOrganizationId: context.organizationId }] }, select: { id: true, buyerOrganizationId: true, buyerBranchId: true } });
    if (!order) throw new NotFoundException("Заказ не найден");
    if (order.buyerOrganizationId === context.organizationId && !await this.buyerBranchAllowed(order, context)) throw new NotFoundException("Заказ не найден");
  }

  private async buyerBranchAllowed(order: { buyerBranchId: string | null }, context: SupplierActorContext) {
    const membership = await this.prisma.organizationMembership.findUnique({ where: { userId_organizationId: { userId: context.actorId, organizationId: context.organizationId } }, select: { branchId: true, status: true } });
    return Boolean(membership?.status === "ACTIVE" && (!membership.branchId || membership.branchId === order.buyerBranchId));
  }

  private async permissions(order: ProposalOrder, context: SupplierActorContext) {
    return {
      supplier: context.organizationId === order.supplierOrganizationId && await this.access.hasAll(context.actorId, context.organizationId, ["order.confirm"]),
      buyer: context.organizationId === order.buyerOrganizationId && await this.buyerBranchAllowed(order, context) && (await this.access.hasAll(context.actorId, context.organizationId, ["order.approve"]) || await this.access.hasAll(context.actorId, context.organizationId, ["order.create"])),
    };
  }

  async get(orderId: string, context: SupplierActorContext) {
    await this.visible(orderId, context);
    return this.prisma.$transaction(async tx => {
      const order = await tx.supplierOrder.findUniqueOrThrow({ where: { id: orderId }, include: proposalOrderInclude });
      const permission = await this.permissions(order, context);
      const proposals = await tx.orderProposal.findMany({ where: { supplierOrderId: orderId }, orderBy: { sequence: "desc" } });
      const requests = await tx.orderChangeRequest.findMany({ where: { supplierOrderId: orderId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
      const now = new Date();
      let unpaid = true;
      try { assertProposalUnpaid(order, order.checkout.paymentIntent); } catch { unpaid = false; }
      const late = lateFulfillmentBudget(order);
      const canAgree = Boolean(late) || unpaid && !manualInvoiceHoldEnd(order);
      const pending = proposals.find(item => item.status === "PENDING");
      const agreed = order.agreedProposalSnapshot ? orderProposalSnapshotSchema.parse(order.agreedProposalSnapshot) : null;
      const expiredDelivery = agreed?.deliveryValidUntil && now >= new Date(agreed.deliveryValidUntil);
      return orderProposalsResponseSchema.parse({ orderId, version: order.version, state: order.proposalState, agreed,
        proposals: proposals.map(item => ({ id: item.id, sequence: item.sequence, baseVersion: item.baseVersion, publishedVersion: item.publishedVersion,
          status: item.status, reason: item.reason, proposedById: item.proposedById, issuedAt: item.issuedAt.toISOString(), expiresAt: item.expiresAt.toISOString(),
          decidedAt: item.decidedAt?.toISOString() ?? null, decidedById: item.decidedById,
          previous: orderProposalBaselineSchema.parse(item.previousSnapshot), snapshot: orderProposalSnapshotSchema.parse(item.snapshot) })),
        requests: requests.map(item => ({ id: item.id, requestedById: item.requestedById, comment: item.comment, status: item.status, createdAt: item.createdAt.toISOString(), closedAt: item.closedAt?.toISOString() ?? null })),
        canPublish: canAgree && permission.supplier, canAccept: canAgree && permission.buyer && order.proposalState === "PENDING" && Boolean(pending && now < pending.expiresAt),
        canRequestChange: canAgree && permission.buyer,
        paymentBlockedReason: !unpaid ? "Оплата или исполнение уже начались" : ["PENDING", "REVIEW_REQUIRED"].includes(order.proposalState)
          ? "Сначала согласуйте актуальные условия заказа" : expiredDelivery ? "Срок окончательной стоимости доставки истёк" : null,
        serverNow: now.toISOString() });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async execute(orderId: string, command: OrderProposalCommand, context: SupplierActorContext, now = new Date()): Promise<OrderProposalResult> {
    const input = orderProposalCommandSchema.parse(command);
    await this.visible(orderId, context);
    const requestHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "SupplierOrder" WHERE id = ${orderId}::uuid FOR UPDATE`;
      const order = await tx.supplierOrder.findUniqueOrThrow({ where: { id: orderId }, include: proposalOrderInclude });
      const permission = await this.permissions(order, context);
      const supplierAction = ["PUBLISH", "CONFIRM_UNCHANGED"].includes(input.action);
      if (!(supplierAction ? permission.supplier : permission.buyer)) throw new ForbiddenException("Это действие доступно только уполномоченной стороне заказа");
      const previous = await tx.orderWorkflowEvent.findUnique({ where: { supplierOrderId_organizationId_idempotencyKey: { supplierOrderId: orderId, organizationId: context.organizationId, idempotencyKey: input.idempotencyKey } } });
      if (previous) {
        if (previous.requestHash !== requestHash || previous.actorId !== context.actorId || previous.action !== `PROPOSAL_${input.action}`)
          throw new ConflictException("Ключ повтора уже использован для другого действия");
        return previous.result as unknown as OrderProposalResult;
      }
      if (order.transferCorrectionId) throw new ConflictException("Оплата на повторной проверке");
      if (order.version !== input.expectedVersion) throw new ConflictException("Заказ изменился. Обновите условия перед повтором");
      const late = lateFulfillmentBudget(order);
      if (!late) {
        assertProposalUnpaid(order, order.checkout.paymentIntent);
        if (manualInvoiceHoldEnd(order)) throw new ConflictException("Действующий счёт сохраняет согласованные условия заказа.");
      } else {
        if (input.action === "CONFIRM_UNCHANGED") throw new ConflictException("Подготовьте предложение, которое явно примет клиника.");
        if (await tx.orderManualReturn.count({ where: { supplierOrderId: order.id, status: { notIn: unagreedClosedReturnStatuses } } }))
          throw new ConflictException("Возврат уже оформлен по этому заказу.");
      }
      if (order.checkout.status !== "COMPLETED") throw new ConflictException("Оформление заказа ещё не завершено");
      const active = await tx.orderProposal.findFirst({ where: { supplierOrderId: orderId, status: "PENDING" } });
      const changes: Prisma.SupplierOrderUpdateInput = { version: { increment: 1 } };
      let proposalId: string | null = null, requestId: string | null = null;

      if (input.action === "PUBLISH") {
        await this.agreements.assertActive(order.supplierOrganizationId);
        const snapshot = await resolveProposalSnapshot(tx, order, input.proposal, context.actorId, now);
        assertCovered(snapshot.money.totalAmountMinor, late);
        if (late) await assertLatePrices(tx, snapshot, now);
        const reference = active && now < active.expiresAt ? orderProposalSnapshotSchema.parse(active.snapshot) : order.agreedProposalSnapshot ? orderProposalSnapshotSchema.parse(order.agreedProposalSnapshot) : null;
        if (reference && (!late || active) && proposalFingerprint(reference.proposal) === proposalFingerprint(snapshot.proposal))
          throw new ConflictException("Условия не изменились. Подтвердите прежние условия либо измените предложение");
        if (active) await tx.orderProposal.update({ where: { id: active.id }, data: { status: "SUPERSEDED", decidedAt: now, decidedById: context.actorId } });
        const latest = await tx.orderProposal.findFirst({ where: { supplierOrderId: orderId }, orderBy: { sequence: "desc" }, select: { sequence: true } });
        const proposal = await tx.orderProposal.create({ data: { supplierOrderId: orderId, sequence: (latest?.sequence ?? 0) + 1,
          baseVersion: order.version, publishedVersion: order.version + 1, proposedById: context.actorId, reason: input.reason,
          previousSnapshot: proposalBaseline(order), snapshot, issuedAt: now, expiresAt: new Date(now.getTime() + proposalLifetimeMs) } });
        proposalId = proposal.id;
        changes.proposalState = "PENDING";
        changes.responseReceivedAt = order.responseReceivedAt ?? now;
        await tx.orderChangeRequest.updateMany({ where: { supplierOrderId: orderId, status: "OPEN" }, data: { status: "ANSWERED", closedAt: now } });
      } else if (input.action === "ACCEPT" || input.action === "DISCUSS" || input.action === "KEEP_DELIVERY_PLAN") {
        if (!active || order.proposalState !== "PENDING") throw new ConflictException("Нет актуального предложения");
        assertProposalActive(active, input.proposalId, now);
        proposalId = active.id;
        if (input.action === "ACCEPT") {
          await this.agreements.assertActive(order.supplierOrganizationId);
          const snapshot = orderProposalSnapshotSchema.parse(active.snapshot);
          assertCovered(snapshot.money.totalAmountMinor, late);
          if (late) await assertLatePrices(tx, snapshot, now);
          Object.assign(changes, await applyAcceptedProposal(tx, order, snapshot, context, active.id, now,
            (offerId, warehouseId, lotId) => this.compliance.assertOfferAllowed(order.buyerOrganizationId, offerId, warehouseId, lotId, context)));
          if (late) {
            const items = await tx.supplierOrderItem.findMany({ where: { supplierOrderId: order.id }, include: { reservation: { include: { externalReservation: true, inventoryLot: true } } } });
            await lockInventoryBalances(tx, items.flatMap(item => item.reservation ? [item.reservation.inventoryBalanceId] : []));
            await consumeOrderStock(tx, { items, supplierOrganizationId: order.supplierOrganizationId });
            Object.assign(changes, { status: "PAID", paymentStatus: "PAID", manualInvoiceDocumentId: order.manualInvoiceDocumentId });
          }
          const previousLines = new Map(orderProposalBaselineSchema.parse(active.previousSnapshot).lines.map(line => [line.itemId, line]));
          const reasons = new Set(snapshot.proposal.lines.flatMap(line => {
            const previousLine = line.sourceItemId ? previousLines.get(line.sourceItemId) : undefined;
            return line.reasonCode && previousLine && !previousLine.giftForItemId && !line.giftForLineId &&
              new Prisma.Decimal(line.quantity).lt(previousLine.quantity) ? [line.reasonCode] : [];
          }));
          if (reasons.size) await tx.commerceMetricEvent.createMany({ skipDuplicates: true, data: [...reasons].map(code => ({
            supplierOrderId: orderId, sourceKey: `refused:${orderId}:${code}`, kind: `REFUSED_${code}`, goodsAmountMinor: "0", commissionAmountMinor: "0",
          })) });
        } else if (input.action === "KEEP_DELIVERY_PLAN") {
          const existing = orderProposalSnapshotSchema.safeParse(order.agreedProposalSnapshot);
          const next = orderProposalSnapshotSchema.parse(active.snapshot).proposal.delivery;
          if (late || !existing.success || next.method !== "SUPPLIER" || next.schedule?.kind !== "TWO" ||
              (existing.data.deliveryValidUntil && Date.parse(existing.data.deliveryValidUntil) <= +now) ||
              !["ACTIVE", "HELD_TRANSFER"].includes(orderReservationState(order, now).status))
            throw new ConflictException("Прежние условия требуют подтверждения поставщика.");
          changes.proposalState = "AGREED";
        } else changes.proposalState = "REVIEW_REQUIRED";
        await tx.orderProposal.update({ where: { id: active.id }, data: { status: input.action === "ACCEPT" ? "ACCEPTED" : "DISCUSSED", decidedAt: now, decidedById: context.actorId } });
      } else if (input.action === "REQUEST_CHANGE") {
        if (await tx.orderChangeRequest.findFirst({ where: { supplierOrderId: orderId, requestedById: context.actorId, status: "OPEN" } }))
          throw new ConflictException("Ваш запрос уже ожидает ответа поставщика");
        const request = await tx.orderChangeRequest.create({ data: { supplierOrderId: orderId, requestedById: context.actorId, comment: input.comment, createdAt: now } });
        requestId = request.id;
      } else if (input.action === "WITHDRAW_REQUEST") {
        const request = await tx.orderChangeRequest.findFirst({ where: { id: input.requestId, supplierOrderId: orderId, requestedById: context.actorId, status: "OPEN" } });
        if (!request) throw new ConflictException("Ваш незавершённый запрос не найден");
        await tx.orderChangeRequest.update({ where: { id: request.id }, data: { status: "WITHDRAWN", closedAt: now } });
        requestId = request.id;
      } else {
        if (!(order.proposalState === "REVIEW_REQUIRED" || order.proposalState === "AGREED" && ["DUE", "EXPIRED"].includes(orderReservationState(order, now).status)) || !order.agreedProposalSnapshot)
          throw new ConflictException("Нет прежней согласованной версии для подтверждения");
        await this.agreements.assertActive(order.supplierOrganizationId);
        Object.assign(changes, await applyAcceptedProposal(tx, order, orderProposalSnapshotSchema.parse(order.agreedProposalSnapshot), context, randomUUID(), now,
          (offerId, warehouseId, lotId) => this.compliance.assertOfferAllowed(order.buyerOrganizationId, offerId, warehouseId, lotId, context)));
        await tx.orderChangeRequest.updateMany({ where: { supplierOrderId: orderId, status: "OPEN" }, data: { status: "ANSWERED", closedAt: now } });
      }
      const updated = await tx.supplierOrder.update({ where: { id: orderId }, data: changes });
      const result: OrderProposalResult = { orderId, version: updated.version, eventId: randomUUID(), proposalId, requestId };
      const { idempotencyKey: _key, ...details } = input;
      await tx.orderWorkflowEvent.create({ data: { id: result.eventId, supplierOrderId: orderId, ...context, action: `PROPOSAL_${input.action}`, idempotencyKey: input.idempotencyKey, requestHash, details, result } });
      await tx.auditLog.create({ data: { ...context, action: `order.proposal.${input.action.toLowerCase()}`, entityType: "SupplierOrder", entityId: orderId, after: result } });
      await tx.outboxEvent.create({ data: { aggregateType: "SupplierOrder", aggregateId: orderId, eventType: "OrderProposalChanged", payload: { ...result, action: input.action, buyerOrganizationId: order.buyerOrganizationId, supplierOrganizationId: order.supplierOrganizationId } } });
      await tx.notification.create({ data: { recipientOrganizationId: supplierAction ? order.buyerOrganizationId : order.supplierOrganizationId,
        eventType: "OrderProposalChanged", channel: "IN_APP", subject: `Условия заказа ${order.orderNumber}`, body: "В заказе появились изменения согласования. Откройте актуальную версию и проверьте условия.",
        aggregateType: "SupplierOrder", aggregateId: orderId, idempotencyKey: `order-proposal:${result.eventId}`, scheduledAt: now, payload: { orderId, action: input.action, proposalId, requestId } } });
      return result;
    }, { timeout: 30000 });
  }
}
