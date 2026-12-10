import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { closedReturnStatuses, orderLineVat, pickupDefectReplacementSchema, sameAcceptedVat, type OrderWorkflowCommand } from "@marketplace/schemas";
import type { MarketplaceAgreementsService } from "../agreements/marketplace-agreements.service";
import type { ComplianceService } from "../compliance/compliance.service";
import { consumeAdditionalOrderStock } from "../inventory/additional-order-stock";
import { assertShipmentLotsUsable, lockInventoryBalances } from "../inventory/lot-eligibility";
import { refreshFulfillmentStatus } from "../logistics/order-fulfillment-state";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";
import { calculateLineTotal } from "./commerce-rules";
import { assertPaidDefectPickup, paidDefectItem } from "./order-pickup-defect-wait";
import type { Order } from "./order-workflow.service";
import { resolveCartOffer } from "./resolve-cart-offer";

type Command = Extract<OrderWorkflowCommand, { action: "PROPOSE_PICKUP_DEFECT_REPLACEMENT" | "DECIDE_PICKUP_DEFECT_REPLACEMENT" }>;
type Dependencies = { agreements: Pick<MarketplaceAgreementsService, "assertActive">; compliance: Pick<ComplianceService, "assertOfferAllowed"> };
const quantity = new Prisma.Decimal(1);
const responseWindowMs = 24 * 60 * 60 * 1000;

function conflict(message: string): never {
  throw new ConflictException({ code: "PICKUP_DEFECT_REPLACEMENT_CONFLICT", message });
}

async function loadReplacement(tx: Prisma.TransactionClient, order: Order, item: Order["items"][number], offerId: string,
  readyAt: Date, context: SupplierActorContext, { agreements, compliance }: Dependencies) {
  // Serialize with offer price writers while allowing compliance evidence to reference this offer.
  await tx.$queryRaw`SELECT id FROM "SupplierOffer" WHERE id = ${offerId}::uuid AND "supplierOrganizationId" = ${order.supplierOrganizationId}::uuid FOR NO KEY UPDATE`;
  const ownedOffer = await tx.supplierOffer.findFirst({ where: { id: offerId, supplierOrganizationId: order.supplierOrganizationId,
    productVariantId: { not: item.productVariantId }, productVariant: { status: "ACTIVE", product: { status: "ACTIVE" } } }, select: { id: true } });
  if (!ownedOffer) conflict("Выберите другой действующий товар этого поставщика.");

  const candidate = await resolveCartOffer(tx, agreements, order.buyerOrganizationId, ownedOffer.id, 1, order.currency, { warehouseId: item.warehouseId });
  const { balance, lot, offer, total, pricingSnapshot, promotion } = candidate;
  if (!balance || balance.source !== "MANUAL" || balance.warehouse.status !== "ACTIVE" || (balance.offerId && balance.offerId !== offer.id) ||
    (balance.freshnessExpiresAt && balance.freshnessExpiresAt <= new Date()) ||
    balance.quantityOnHand.minus(balance.quantityReserved).minus(balance.safetyStock).lt(quantity) ||
    (lot?.expirationDate && lot.expirationDate <= readyAt) || (lot?.offerId && lot.offerId !== offer.id))
    conflict("Годный аналог недоступен на складе самовывоза. Проверьте остаток и срок годности.");
  const pickup = await tx.offerDeliveryOption.findFirst({ where: { offerId: offer.id, warehouseId: item.warehouseId,
    method: "PICKUP", status: "ACTIVE", priceType: "FREE" }, select: { id: true } });
  if (!pickup) conflict("Для аналога нужен бесплатный самовывоз с исходного склада.");

  const remaining = item.acceptedQuantity.minus(quantity);
  const remainderTotal = calculateLineTotal(item.unitPriceMinor.toString(), remaining.toString());
  if (promotion || !total.eq(item.unitPriceMinor) || !remainderTotal.plus(total).eq(item.totalPriceMinor) ||
    !sameAcceptedVat(orderLineVat(item.offerSnapshot, total.toString()), pricingSnapshot.tax))
    conflict("Аналог должен сохранять оплаченную стоимость и налоговые условия заказа без акции.");
  await compliance.assertOfferAllowed(order.buyerOrganizationId, offer.id, item.warehouseId, lot?.id ?? null, context);
  const original = await tx.productVariant.findUniqueOrThrow({ where: { id: item.productVariantId }, select: { product: { select: { canonicalName: true } } } });
  return { balance, lot, pricingSnapshot, remainderTotal, remaining, terms: pickupDefectReplacementSchema.parse({
    offerId: offer.id, offerVersion: offer.version, productVariantId: offer.productVariantId, originalName: original.product.canonicalName,
    name: offer.productVariant.product.canonicalName, sku: offer.supplierSku ?? offer.productVariant.sku,
    unit: offer.packaging?.name ?? offer.saleUnit?.nameRu ?? null, baseUnitsPerSaleUnit: offer.baseUnitsPerSaleUnit.toString(),
    unitPriceMinor: total.toString(), orderTotalMinor: order.subtotalAmountMinor.toString(), currency: order.currency,
  }) };
}

/** Called under the order lock. The consent, stock and fulfillment lines commit together. */
export async function pickupDefectReplacement(tx: Prisma.TransactionClient, order: Order, input: Command,
  context: SupplierActorContext, now: Date, dependencies: Dependencies): Promise<Prisma.SupplierOrderUpdateInput> {
  const proposal = order.pickupDefectWait;
  if (input.action === "PROPOSE_PICKUP_DEFECT_REPLACEMENT") {
    if ((proposal && proposal.status !== "EXPIRED") || await tx.orderManualReturn.count({ where: { supplierOrderId: order.id, status: { notIn: closedReturnStatuses } } }))
      conflict("По заказу уже есть предложение по браку или открытое обращение.");
    if (proposal && proposal.orderItemId !== input.orderItemId) conflict("Опубликуйте новое предложение по той же бракованной позиции.");
    const originalReadyAt = await assertPaidDefectPickup(tx, order);
    const proposedReadyAt = new Date(input.readyAt);
    if (proposedReadyAt < originalReadyAt || proposedReadyAt <= now) conflict("Укажите будущий срок готовности не раньше исходного.");
    const { item } = paidDefectItem(order, input.orderItemId, quantity);
    const { terms } = await loadReplacement(tx, order, item, input.replacementOfferId, proposedReadyAt, context, dependencies);
    const publishedAt = new Date();
    const replacementRevision = (proposal?.replacementRevision ?? 0) + 1;
    const replacementDeadlineAt = new Date(publishedAt.getTime() + responseWindowMs);
    const publication = { reason: input.reason, originalReadyAt, proposedReadyAt, replacement: terms,
      replacementRevision, replacementDeadlineAt, replacementPublishedById: context.actorId!, status: "PROPOSED" };
    if (proposal) await tx.pickupDefectWait.update({ where: { supplierOrderId: order.id }, data: publication });
    else await tx.pickupDefectWait.create({ data: { ...publication, supplierOrderId: order.id, orderItemId: item.id, quantity } });
    return {};
  }
  if (proposal?.replacementDeadlineAt && now >= proposal.replacementDeadlineAt && ["PROPOSED", "EXPIRED"].includes(proposal.status))
    conflict("Срок ответа на предложение истёк. Дождитесь актуальных условий.");
  if (!proposal?.replacement || proposal.status !== "PROPOSED") conflict("Открытое предложение замены не найдено.");
  if ((input.revision ?? 1) !== (proposal.replacementRevision ?? 1)) conflict("Предложение замены обновилось. Проверьте актуальные условия.");
  if (!input.accepted) {
    await tx.pickupDefectWait.update({ where: { supplierOrderId: order.id }, data: { status: "DECLINED" } });
    return {};
  }
  if (proposal.proposedReadyAt <= now) conflict("Предложенный срок прошёл. Обратитесь в поддержку.");
  const originalReadyAt = await assertPaidDefectPickup(tx, order);
  if (originalReadyAt.getTime() !== proposal.originalReadyAt.getTime()) conflict("Исходные условия изменились. Обратитесь в поддержку.");
  const expected = pickupDefectReplacementSchema.parse(proposal.replacement);
  const { item, reservation } = paidDefectItem(order, proposal.orderItemId, quantity);
  const paidLines = order.items.filter(line => line.acceptedQuantity.gt(0));
  const stock = await loadReplacement(tx, order, item, expected.offerId, proposal.proposedReadyAt, context, dependencies);
  if (JSON.stringify(stock.terms) !== JSON.stringify(expected)) conflict("Условия аналога изменились. Обратитесь в поддержку.");

  await lockInventoryBalances(tx, [stock.balance.id, ...paidLines.flatMap(line => line.reservation ? [line.reservation.inventoryBalanceId] : [])]);
  await assertShipmentLotsUsable(tx, order.supplierOrganizationId, paidLines.filter(line => line.id !== item.id || stock.remaining.gt(0)));
  const consumed = await consumeAdditionalOrderStock(tx, {
    balanceId: stock.balance.id, supplierOrganizationId: order.supplierOrganizationId, warehouseId: item.warehouseId,
    productVariantId: expected.productVariantId, offerId: expected.offerId, lotId: stock.lot?.id ?? null, quantity,
    manualOnly: true, referenceType: "PICKUP_DEFECT_REPLACEMENT", referenceId: order.id, idempotencyKey: `pickup-defect-replacement:${order.id}`,
  }, "PICKUP_DEFECT_REPLACEMENT_CONFLICT");
  const replacementLine = await tx.supplierOrderItem.create({ data: {
    supplierOrderId: order.id, offerId: expected.offerId, productVariantId: expected.productVariantId, replacementForItemId: item.id,
    warehouseId: item.warehouseId, inventoryLotId: consumed.inventoryLotId, quantity, acceptedQuantity: quantity,
    unitPriceMinor: expected.unitPriceMinor, totalPriceMinor: expected.unitPriceMinor, currency: order.currency, status: "CONFIRMED",
    offerSnapshot: { ...expected, replacedOrderItemId: item.id, supplierOrganizationId: order.supplierOrganizationId, pricing: stock.pricingSnapshot },
    inventorySnapshot: { balanceId: stock.balance.id, warehouseId: item.warehouseId, lotId: consumed.inventoryLotId },
  } });
  await tx.inventoryReservation.update({ where: { id: consumed.id }, data: { supplierOrderItemId: replacementLine.id } });
  const reduced = await tx.inventoryReservation.updateMany({ where: { id: reservation.id, status: "CONSUMED", quantity: item.acceptedQuantity },
    data: stock.remaining.isZero() ? { status: "RELEASED" } : { quantity: stock.remaining } });
  if (reduced.count !== 1) conflict("Исходное складское списание изменилось. Проверьте состав заказа.");
  await tx.supplierOrderItem.update({ where: { id: item.id }, data: { acceptedQuantity: stock.remaining, totalPriceMinor: stock.remainderTotal,
    ...(stock.remaining.isZero() ? { status: "CANCELLED" } : {}), decisionReason: proposal.reason, decisionReasonCode: "STOCK" } });
  const obsolete = { supplierOrderId: order.id, status: { not: "CANCELLED" as const }, items: { some: { supplierOrderItemId: item.id } } };
  await tx.fulfillmentStep.updateMany({ where: { shipment: obsolete, status: { notIn: ["CANCELLED", "COMPLETED"] } }, data: { status: "CANCELLED" } });
  await tx.shipment.updateMany({ where: obsolete, data: { status: "CANCELLED", version: { increment: 1 } } });
  await tx.pickupDefectWait.update({ where: { supplierOrderId: order.id }, data: { status: "STOCK_SECURED", acceptedAt: now, stockSecuredAt: now } });
  await tx.auditLog.create({ data: { ...context, action: "inventory.pickup_defect_alternative_consumed", entityType: "InventoryReservation", entityId: consumed.id,
    after: { orderId: order.id, originalOrderItemId: item.id, replacementOrderItemId: replacementLine.id, originalReservationId: reservation.id,
      keptOutOfStock: quantity.toString(), terms: expected } } });
  return { status: await refreshFulfillmentStatus(tx, order.id) };
}
