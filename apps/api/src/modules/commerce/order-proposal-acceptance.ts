import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { calculateVatLine, orderDecisionQuantityTextSchema, orderProposalSnapshotSchema, type OrderProposalSnapshot } from "@marketplace/schemas";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";
import { lockInventoryBalances, lotIsUsable, usableLotWhere } from "../inventory/lot-eligibility";
import { assertVatCurrent } from "../vat/vat-rules";
import { calculateLineTotal } from "./commerce-rules";
import { validateProposalReferences, type ProposalOrder } from "./order-proposal-data";
import { resolveTestPlatformaQuote } from "./platforma-delivery-trips";

const jsonRecord = (value: Prisma.JsonValue): Prisma.JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value : {};

async function releaseLocal(tx: Prisma.TransactionClient, order: ProposalOrder, item: ProposalOrder["items"][number], context: SupplierActorContext, now: Date) {
  const reservation = item.reservation;
  if (!reservation || reservation.status !== "ACTIVE") return;
  if (reservation.externalReservation) throw new ConflictException("Изменение внешнего резерва требует подтверждения интеграции поставщика");
  const usable = !reservation.inventoryLot || lotIsUsable(reservation.inventoryLot, now);
  await tx.inventoryBalance.update({ where: { id: reservation.inventoryBalanceId }, data: { quantityReserved: { decrement: reservation.quantity },
    ...(usable ? { quantityAvailable: { increment: reservation.quantity } } : {}), version: { increment: 1 } } });
  if (reservation.inventoryLotId) await tx.inventoryLot.update({ where: { id: reservation.inventoryLotId }, data: { quantityReserved: { decrement: reservation.quantity },
    ...(usable ? { quantityAvailable: { increment: reservation.quantity } } : {}), version: { increment: 1 } } });
  await tx.inventoryReservation.update({ where: { id: reservation.id }, data: { status: "RELEASED", supplierOrderItemId: null } });
  await tx.auditLog.create({ data: { ...context, action: "inventory.reservation.released", entityType: "InventoryReservation", entityId: reservation.id,
    after: { reason: "ORDER_PROPOSAL_ACCEPTED", orderId: order.id, quantity: reservation.quantity.toString() } } });
  await tx.outboxEvent.create({ data: { aggregateType: "InventoryReservation", aggregateId: reservation.id, eventType: "InventoryReleased",
    payload: { supplierOrganizationId: order.supplierOrganizationId, reservationId: reservation.id, balanceId: reservation.inventoryBalanceId } } });
}

export async function applyAcceptedProposal(tx: Prisma.TransactionClient, order: ProposalOrder, snapshot: OrderProposalSnapshot,
  context: SupplierActorContext, proposalId: string, now: Date,
  assertAllowed: (offerId: string, warehouseId: string, lotId: string | null) => Promise<unknown>): Promise<Prisma.SupplierOrderUpdateInput> {
  if (snapshot.proposal.lines.some(line => !line.giftForLineId && !orderDecisionQuantityTextSchema.safeParse(line.quantity).success))
    throw new ConflictException("В предложении есть количество больше 100 или некорректная точность. Поставщику нужно обновить предложение.");
  await validateProposalReferences(tx, order, snapshot.proposal);
  if (snapshot.proposal.delivery.method === "PLATFORMA") {
    const quote = await resolveTestPlatformaQuote(tx, order, snapshot.proposal, now);
    if (!snapshot.platformaTariff || !quote.totalAmountMinor.eq(snapshot.money.deliveryAmountMinor) ||
        quote.guaranteedUntil.toISOString() !== snapshot.deliveryValidUntil ||
        JSON.stringify(quote.tariff) !== JSON.stringify(snapshot.platformaTariff)) {
      throw new ConflictException("Гарантия окончательной стоимости перевозчика не подтверждена");
    }
  }
  if (snapshot.deliveryValidUntil && now >= new Date(snapshot.deliveryValidUntil)) throw new ConflictException("Срок окончательной стоимости доставки истёк. Нужна новая версия предложения");
  if (snapshot.deliveryTax) await assertVatCurrent(tx, order.supplierOrganizationId, snapshot.deliveryTax);
  const lines = snapshot.proposal.lines;
  const balances = await Promise.all(lines.map(async line => {
    if (new Prisma.Decimal(line.quantity).isZero()) return null;
    const offer = await tx.supplierOffer.findUniqueOrThrow({ where: { id: line.offerId } });
    const balance = await tx.inventoryBalance.findFirst({ where: { supplierOrganizationId: order.supplierOrganizationId, warehouseId: line.warehouseId, productVariantId: offer.productVariantId } });
    if (!balance || balance.offerId && balance.offerId !== line.offerId) throw new ConflictException("Остаток позиции на выбранном складе недоступен");
    return { balance, offer };
  }));
  await lockInventoryBalances(tx, [...balances.flatMap(value => value ? [value.balance.id] : []), ...order.items.flatMap(item => item.reservation ? [item.reservation.inventoryBalanceId] : [])]);
  const currentItems = await tx.supplierOrderItem.findMany({ where: { supplierOrderId: order.id }, include: { productVariant: { include: { product: true } }, reservation: { include: { externalReservation: true, inventoryLot: true } } } });
  const keep = new Set<string>();
  for (const item of currentItems) {
    const line = lines.find(candidate => candidate.sourceItemId === item.id);
    const reservation = item.reservation;
    const same = line && reservation?.status === "ACTIVE" && reservation.expiresAt > now &&
      item.offerId === line.offerId && item.warehouseId === line.warehouseId && reservation.quantity.eq(line.quantity) &&
      (!reservation.inventoryLot || lotIsUsable(reservation.inventoryLot, now));
    if (same && (!reservation.externalReservation || reservation.externalReservation.status === "ACTIVE")) keep.add(item.id);
    else {
      if (reservation?.externalReservation) throw new ConflictException("Внешний резерв изменился. Сначала уточните его состояние у поставщика");
      await releaseLocal(tx, order, item, context, now);
      if (reservation && reservation.status !== "ACTIVE" && reservation.supplierOrderItemId)
        await tx.inventoryReservation.update({ where: { id: reservation.id }, data: { supplierOrderItemId: null } });
    }
  }
  const itemIds = new Map(lines.map(line => [line.lineId, line.sourceItemId ?? line.lineId]));
  for (const [index, line] of lines.entries()) {
    const quantity = new Prisma.Decimal(line.quantity);
    const itemId = itemIds.get(line.lineId)!;
    if (quantity.isZero()) {
      if (line.sourceItemId) await tx.supplierOrderItem.update({ where: { id: itemId }, data: { acceptedQuantity: 0, totalPriceMinor: 0, status: "REJECTED", decisionReason: "Исключено по согласованному предложению" } });
      continue;
    }
    const { offer } = balances[index]!;
    const balance = await tx.inventoryBalance.findUniqueOrThrow({ where: { id: balances[index]!.balance.id } });
    const policy = await tx.freshnessPolicy.findFirst({ where: { scopeKey: { in: ["global", order.supplierOrganizationId] }, source: balance.source, dataType: "INVENTORY", status: "ACTIVE" }, orderBy: [{ priority: "asc" }, { supplierOrganizationId: { sort: "desc", nulls: "last" } }] });
    const threshold = policy?.staleAfterMinutes ?? (["API", "ERP"].includes(balance.source) ? 15 : balance.source === "IMPORT" ? 1440 : 2880);
    const freshUntil = balance.freshnessExpiresAt ?? (balance.lastSuccessfulSyncAt ? new Date(balance.lastSuccessfulSyncAt.getTime() + threshold * 60000) : null);
    if (balance.freshnessStatus !== "FRESH" || !freshUntil || freshUntil <= now) throw new ConflictException("Поставщику нужно подтвердить актуальный остаток перед принятием");
    const existing = currentItems.find(item => item.id === line.sourceItemId);
    const tax = snapshot.lineTaxes[line.lineId] ?? null;
    if (tax) await assertVatCurrent(tx, order.supplierOrganizationId, tax);
    const total = calculateLineTotal(line.unitPriceMinor, line.quantity);
    const oldSnapshot = existing ? jsonRecord(existing.offerSnapshot) : {};
    const oldPricing = oldSnapshot.pricing ? jsonRecord(oldSnapshot.pricing) : {};
    const data = { offerId: line.offerId, productVariantId: offer.productVariantId, warehouseId: line.warehouseId,
      quantity, acceptedQuantity: quantity, unitPriceMinor: new Prisma.Decimal(line.unitPriceMinor), totalPriceMinor: total,
      giftForItemId: line.giftForLineId ? itemIds.get(line.giftForLineId)! : null, status: "CONFIRMED" as const, decisionReason: null,
      offerSnapshot: { ...oldSnapshot, offerId: offer.id, offerVersion: offer.version, supplierOrganizationId: order.supplierOrganizationId, proposalId,
        pricing: { ...oldPricing, amountMinor: line.unitPriceMinor, tax: tax ? calculateVatLine(total.toString(), tax) : null } } as Prisma.InputJsonValue };
    if (existing) await tx.supplierOrderItem.update({ where: { id: itemId }, data: { ...data,
      ...(line.giftForLineId ? { cartItemId: null } : !existing.cartItemId ? { sourceProposalId: existing.sourceProposalId ?? proposalId } : {}) } });
    else await tx.supplierOrderItem.create({ data: { ...data, id: itemId, supplierOrderId: order.id, sourceProposalId: proposalId, currency: order.currency, inventorySnapshot: { balanceId: balance.id } } });
    if (!keep.has(itemId)) {
      if (balance.quantityAvailable.lt(quantity)) throw new ConflictException("Доступного остатка недостаточно. Запросите новую версию предложения");
      const lot = await tx.inventoryLot.findFirst({ where: { inventoryBalanceId: balance.id, ...usableLotWhere(now), quantityAvailable: { gte: quantity } }, orderBy: [{ expirationDate: { sort: "asc", nulls: "last" } }, { id: "asc" }] });
      if (!lot && await tx.inventoryLot.count({ where: { inventoryBalanceId: balance.id } })) throw new ConflictException("Нет пригодной партии для согласованного количества");
      await assertAllowed(line.offerId, line.warehouseId, lot?.id ?? null);
      const changed = await tx.inventoryBalance.updateMany({ where: { id: balance.id, version: balance.version, quantityAvailable: { gte: quantity } }, data: { quantityAvailable: { decrement: quantity }, quantityReserved: { increment: quantity }, version: { increment: 1 } } });
      if (changed.count !== 1) throw new ConflictException("Остаток изменился во время согласования");
      if (lot) {
        const changedLot = await tx.inventoryLot.updateMany({ where: { id: lot.id, ...usableLotWhere(now), quantityAvailable: { gte: quantity } }, data: { quantityAvailable: { decrement: quantity }, quantityReserved: { increment: quantity }, version: { increment: 1 } } });
        if (changedLot.count !== 1) throw new ConflictException("Партия изменилась во время согласования");
      }
      await tx.supplierOrderItem.update({ where: { id: itemId }, data: { inventoryLotId: lot?.id ?? null, inventorySnapshot: { balanceId: balance.id, balanceVersion: balance.version + 1, warehouseId: balance.warehouseId, lotId: lot?.id ?? null, freshnessStatus: balance.freshnessStatus } } });
      const reservation = await tx.inventoryReservation.create({ data: { inventoryBalanceId: balance.id, inventoryLotId: lot?.id ?? null,
        supplierOrganizationId: order.supplierOrganizationId, warehouseId: line.warehouseId, productVariantId: offer.productVariantId, quantity,
        expiresAt: new Date(now.getTime() + 30 * 60000), idempotencyKey: `proposal:${proposalId}:${line.lineId}`, referenceType: "ORDER_PROPOSAL", referenceId: proposalId, supplierOrderItemId: itemId } });
      await tx.outboxEvent.create({ data: { aggregateType: "InventoryReservation", aggregateId: reservation.id, eventType: "InventoryReserved", payload: { supplierOrganizationId: order.supplierOrganizationId, reservationId: reservation.id, balanceId: balance.id, quantity: quantity.toString() } } });
    } else await assertAllowed(line.offerId, line.warehouseId, existing?.inventoryLotId ?? null);
    const refreshed = await tx.inventoryBalance.findUniqueOrThrow({ where: { id: balance.id } });
    await tx.inventoryBalance.update({ where: { id: balance.id }, data: { availabilityStatus: refreshed.quantityAvailable.lte(0) ? "OUT_OF_STOCK" : refreshed.quantityAvailable.lte(5) ? "LOW_STOCK" : "IN_STOCK" } });
  }
  const agreed = orderProposalSnapshotSchema.parse({ ...snapshot, proposal: { ...snapshot.proposal, lines: lines.filter(line => line.sourceItemId || new Prisma.Decimal(line.quantity).gt(0)).map(line => ({ ...line, sourceItemId: itemIds.get(line.lineId)! })) } });
  return { proposalState: "AGREED", agreedProposalSnapshot: agreed, subtotalAmountMinor: snapshot.money.goodsAmountMinor,
    deliveryAmountMinor: snapshot.money.deliveryAmountMinor, deliveryRecipient: snapshot.money.deliveryRecipient,
    deliveryValidUntil: snapshot.deliveryValidUntil ? new Date(snapshot.deliveryValidUntil) : null, status: "CONFIRMED", manualInvoiceDocumentId: null };
}
