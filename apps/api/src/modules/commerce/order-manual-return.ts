import { ConflictException } from "@nestjs/common";
import { supplierOrderPayableMinor } from "./order-proposal-payment";
import { Prisma } from "@prisma/client";
import { agreedPickupAddress, defectReturnLineSchema, orderItemPromotion, returnLineSchema, unagreedClosedReturnStatuses } from "@marketplace/schemas";
import type { OrderWorkflowCommand } from "@marketplace/schemas";
import type { Order } from "./order-workflow.service";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";
import { manualPaymentSummary, partialCancellationRefundMinor } from "./manual-payment-rules";
import { assertShipmentLotsUsable, lockInventoryBalances, lotIsUsable } from "../inventory/lot-eligibility";
import { calculateLineTotal } from "./commerce-rules";
import { refreshFulfillmentStatus } from "../logistics/order-fulfillment-state";
import { operatorAudience } from "../support/conversation-review";
import { manualRefundDeadline } from "./manual-refund-calendar";
import { escalateManualRefund } from "./manual-refund-overdue";

export const manualReturnActions = ["REQUEST_RETURN", "DECLARE_LATE_REFUND", "DECIDE_RETURN", "WITHDRAW_PARTIAL_CANCELLATION", "CONFIRM_PICKUP_RESUMPTION",
  "PROPOSE_PICKUP_DEFECT_REDUCTION", "DECIDE_PICKUP_DEFECT_REDUCTION", "SEND_RETURN_GOODS", "RECEIVE_RETURN_GOODS", "SEND_MANUAL_REFUND", "RECEIVE_MANUAL_REFUND",
  "REPORT_MANUAL_REFUND_NOT_RECEIVED"];
const lines = returnLineSchema.array();
type ReturnLine = ReturnType<typeof returnLineSchema.parse>;
type CancellationReservation = NonNullable<Order["items"][number]["reservation"]>;
const zero = () => new Prisma.Decimal(0);
function fail(message: string): never { throw new ConflictException(message); }

// Cumulative rounding makes several partial refunds sum to the original line.
export function returnedLineAmount(total: Prisma.Decimal, accepted: Prisma.Decimal, previous: Prisma.Decimal, quantity: Prisma.Decimal) {
  const scaled = (q: Prisma.Decimal) => BigInt(q.toFixed(6).replace(".", ""));
  const denominator = scaled(accepted);
  const value = (q: Prisma.Decimal) => (BigInt(total.toFixed(0)) * scaled(q) * 2n + denominator) / (2n * denominator);
  return new Prisma.Decimal((value(previous.plus(quantity)) - value(previous)).toString());
}

async function stopUnshippedOrder(tx: Prisma.TransactionClient, order: Order) {
  const dispatched = await tx.shipment.count({ where: { supplierOrderId: order.id, OR: [
    { dispatchedAt: { not: null } }, { status: { in: ["DISPATCHED", "IN_TRANSIT", "PARTIALLY_DELIVERED", "DELIVERED", "FAILED", "RETURNED"] } },
    { items: { some: { deliveredQuantity: { gt: 0 } } } },
  ] } });
  if (dispatched) fail("Товар уже отправлен. Согласуйте возврат товара вместо отмены.");
  await lockInventoryBalances(tx, order.items.flatMap(item => item.reservation ? [item.reservation.inventoryBalanceId] : []));
  for (const item of order.items) {
    if (!item.reservation) continue;
    const reservation = await tx.inventoryReservation.findUniqueOrThrow({ where: { id: item.reservation.id }, include: { inventoryLot: true, externalReservation: true } });
    if (reservation.externalReservation) fail("Внешний резерв требует отдельного согласования.");
    const reserved = reservation.status === "ACTIVE" ? reservation.quantity : zero();
    const consumed = reservation.status === "CONSUMED" && order.paymentStatus === "PAID"
      ? item.acceptedQuantity ?? reservation.quantity : item.paidPartQuantity ?? zero();
    if (reserved.plus(consumed).isZero()) continue;
    await restoreCancellationStock(tx, reservation, reserved, consumed);
    await tx.inventoryReservation.update({ where: { id: reservation.id }, data: { status: "RELEASED" } });
  }
  await tx.fulfillmentStep.updateMany({ where: { shipment: { supplierOrderId: order.id }, status: { notIn: ["COMPLETED", "CANCELLED"] } }, data: { status: "CANCELLED" } });
  await tx.shipment.updateMany({ where: { supplierOrderId: order.id, status: { not: "CANCELLED" } }, data: { status: "CANCELLED", version: { increment: 1 } } });
}

async function restoreCancellationStock(tx: Prisma.TransactionClient, reservation: CancellationReservation, reserved: Prisma.Decimal, consumed: Prisma.Decimal) {
  const quantity = reserved.plus(consumed);
  const usable = !reservation.inventoryLot || lotIsUsable(reservation.inventoryLot, new Date(), consumed.gt(0));
  const changed = await tx.inventoryBalance.updateMany({ where: { id: reservation.inventoryBalanceId,
    quantityReserved: { gte: reserved } }, data: {
    quantityOnHand: { increment: consumed }, quantityReserved: { decrement: reserved },
    ...(usable ? { quantityAvailable: { increment: quantity } } : {}), version: { increment: 1 },
  } });
  if (changed.count !== 1) fail("Резерв изменился. Отмена не выполнена.");
  if (reservation.inventoryLotId) {
    const changedLot = await tx.inventoryLot.updateMany({ where: { id: reservation.inventoryLotId,
      quantityReserved: { gte: reserved } }, data: {
      quantityOnHand: { increment: consumed }, quantityReserved: { decrement: reserved },
      ...(usable ? { quantityAvailable: { increment: quantity }, status: "ACTIVE" } : {}), version: { increment: 1 },
    } });
    if (changedLot.count !== 1) fail("Резерв партии изменился. Отмена не выполнена.");
  }
  const balance = await tx.inventoryBalance.findUniqueOrThrow({ where: { id: reservation.inventoryBalanceId } });
  await tx.inventoryBalance.update({ where: { id: balance.id }, data: { availabilityStatus: balance.quantityAvailable.gt(0) ? "IN_STOCK" : "OUT_OF_STOCK" } });
}

const preHandoffStatuses = ["DRAFT", "PLANNED", "PACKING", "READY", "CANCELLED"];

export function canRequestPartialPickupCancellation(order: Pick<Order, "paymentStatus" | "status" | "paymentAllocation" | "agreedProposalSnapshot" | "deliveryAmountMinor" | "transferClaims"> & {
  items: Pick<Order["items"][number], "giftForItemId" | "offerSnapshot" | "paidPartQuantity">[];
  shipments: { method: string; status: string; dispatchedAt: Date | null }[];
}) {
  return order.paymentStatus === "PAID" && ["PAID", "ASSEMBLING", "READY_TO_SHIP"].includes(order.status) && !order.paymentAllocation &&
    Boolean(agreedPickupAddress(order.agreedProposalSnapshot)) && order.deliveryAmountMinor.isZero() &&
    order.transferClaims.every(claim => claim.status === "CONFIRMED") &&
    !order.items.some(item => item.giftForItemId || item.paidPartQuantity.gt(0) || orderItemPromotion(item.offerSnapshot)) &&
    order.shipments.every(shipment => !shipment.dispatchedAt && preHandoffStatuses.includes(shipment.status) && (shipment.status === "CANCELLED" || shipment.method === "PICKUP"));
}

async function partialPickupPlan(tx: Prisma.TransactionClient, order: Order, requested: ReturnLine[]) {
  const shipments = await tx.shipment.findMany({ where: { supplierOrderId: order.id }, include: { items: true } });
  if (!canRequestPartialPickupCancellation({ ...order, shipments }))
    fail("Частичная отмена доступна до выдачи полностью оплаченного самовывоза без изменения условий доставки или акции.");
  const itemIds = new Set(requested.map(line => line.orderItemId));
  if (!requested.length || itemIds.size !== requested.length) fail("Укажите количество по каждой отменяемой позиции один раз.");
  const affectedShipments = shipments.filter(shipment => shipment.status !== "CANCELLED" &&
    shipment.items.some(item => itemIds.has(item.supplierOrderItemId))).map(shipment => shipment.id);
  if (affectedShipments.length && await tx.document.count({ where: { shipmentId: { in: affectedShipments }, kind: "WAYBILL", immutableAt: { not: null } } }))
    fail("По выдаче уже оформлена накладная. Для изменения обратитесь в поддержку.");
  const updates = requested.map(line => {
    const item = order.items.find(item => item.id === line.orderItemId);
    const quantity = new Prisma.Decimal(line.quantity);
    if (!item || !quantity.gt(0) || quantity.gt(item.acceptedQuantity)) fail("Количество отмены превышает согласованное количество позиции.");
    const reservation = item.reservation;
    if (!reservation || reservation.status !== "CONSUMED" || reservation.externalReservation || !reservation.quantity.eq(item.acceptedQuantity))
      fail("Для частичной отмены нужен оплаченный товар с учтённым внутренним складским списанием.");
    const remaining = item.acceptedQuantity.minus(quantity);
    const total = calculateLineTotal(item.unitPriceMinor.toString(), remaining.toString());
    return { item, reservation, quantity, remaining, total };
  });
  const amount = updates.reduce((sum, line) => sum.plus(line.item.totalPriceMinor.minus(line.total)), zero());
  if (!amount.gt(0) || !amount.lt(order.subtotalAmountMinor)) fail("При частичной отмене в заказе должны остаться оплаченные товары.");
  return { updates, amount, affectedShipments };
}

async function applyPickupReduction(tx: Prisma.TransactionClient, order: Order, plan: Awaited<ReturnType<typeof partialPickupPlan>>, reason: string, restock: boolean) {
  await lockInventoryBalances(tx, plan.updates.map(line => line.reservation.inventoryBalanceId));
  for (const { item, reservation, quantity, remaining, total } of plan.updates) {
    if (restock) {
      const currentReservation = await tx.inventoryReservation.findUniqueOrThrow({ where: { id: reservation.id }, include: { inventoryLot: true, externalReservation: true } });
      await restoreCancellationStock(tx, currentReservation, zero(), quantity);
    }
    const changed = await tx.inventoryReservation.updateMany({ where: { id: reservation.id, status: "CONSUMED", quantity: item.acceptedQuantity, externalReservation: { is: null } },
      data: remaining.isZero() ? { status: "RELEASED" } : { quantity: remaining } });
    if (changed.count !== 1) fail("Складское списание изменилось. Проверьте состав заказа.");
    await tx.supplierOrderItem.update({ where: { id: item.id }, data: { acceptedQuantity: remaining, totalPriceMinor: total,
      ...(remaining.isZero() ? { status: "CANCELLED" } : {}), decisionReason: reason } });
  }
  await tx.fulfillmentStep.updateMany({ where: { shipmentId: { in: plan.affectedShipments }, status: { notIn: ["COMPLETED", "CANCELLED"] } }, data: { status: "CANCELLED" } });
  await tx.shipment.updateMany({ where: { id: { in: plan.affectedShipments } }, data: { status: "CANCELLED", version: { increment: 1 } } });
  return { subtotalAmountMinor: order.subtotalAmountMinor.minus(plan.amount), status: await refreshFulfillmentStatus(tx, order.id) };
}

async function assertPickupCanResume(tx: Prisma.TransactionClient, order: Order) {
  const shipments = await tx.shipment.findMany({ where: { supplierOrderId: order.id }, select: { method: true, status: true, dispatchedAt: true } });
  if (!canRequestPartialPickupCancellation({ ...order, shipments })) fail("Условия оплаченного самовывоза изменились. Обратитесь в поддержку.");
  const items = order.items.filter(item => item.acceptedQuantity.gt(0));
  const ids = items.flatMap(item => item.reservation ? [item.reservation.id] : []);
  if (!items.length || ids.length !== items.length) fail("Не удалось подтвердить товар для выдачи. Обратитесь в поддержку.");
  await lockInventoryBalances(tx, items.flatMap(item => item.reservation ? [item.reservation.inventoryBalanceId] : []));
  const reservations = await tx.inventoryReservation.findMany({ where: { id: { in: ids }, status: "CONSUMED",
    warehouse: { status: "ACTIVE", supplierOrganizationId: order.supplierOrganizationId }, externalReservation: { is: null } } });
  const byItemId = new Map(reservations.map(reservation => [reservation.supplierOrderItemId, reservation]));
  for (const item of items) {
    const reservation = byItemId.get(item.id);
    if (!reservation || !reservation.quantity.eq(item.acceptedQuantity) || reservation.warehouseId !== item.warehouseId)
      fail("Не удалось подтвердить товар для выдачи. Обратитесь в поддержку.");
  }
  await assertShipmentLotsUsable(tx, order.supplierOrganizationId, reservations);
}

// P12 preserves the quantity already handed over. New P06 approvals add
// their own quantities, so the cumulative value covers both without overlap.
export type CommitmentOrder = Pick<Order, "transferClaims" | "deliveryRecipient" | "deliveryAmountMinor"> & {
  items: Pick<Order["items"][number], "paidPartQuantity" | "totalPriceMinor" | "acceptedQuantity">[];
};

export function correctedCommitmentMinor(order: CommitmentOrder) {
  if (!order.transferClaims.some(claim => claim.correctedAmountMinor != null)) return null;
  const lines = order.items.filter(item => item.paidPartQuantity.gt(0));
  return lines.reduce((sum, item) =>
    sum.plus(returnedLineAmount(item.totalPriceMinor, item.acceptedQuantity, zero(), item.paidPartQuantity)),
    order.deliveryRecipient === "SUPPLIER" && lines.length ? order.deliveryAmountMinor : zero());
}

export async function manualReturn(tx: Prisma.TransactionClient, order: Order, input: OrderWorkflowCommand, context: SupplierActorContext, now: Date): Promise<Prisma.SupplierOrderUpdateInput> {
  if (order.paymentAllocation) fail("Возврат внешнего платёжного контура выполняется отдельно.");
  const returns = await tx.orderManualReturn.findMany({ where: { supplierOrderId: order.id }, orderBy: { createdAt: "asc" } });
  const summary = manualPaymentSummary(supplierOrderPayableMinor(order), order.transferClaims, partialCancellationRefundMinor(returns));
  const committed = returns.filter(value => !unagreedClosedReturnStatuses.includes(value.status));
  const refunded = committed.reduce((sum, value) => sum.plus(value.amountMinor), zero());
  const confirmed = new Prisma.Decimal(summary.confirmedAmountMinor);
  if (input.action === "DECLARE_LATE_REFUND") {
    if (order.items.some(item => item.paidPartQuantity?.gt(0)) && order.status !== "CANCELLED") {
      if (!order.manualReserveReleasedAt || order.paymentStatus !== "UNPAID" || committed.some(value => value.status !== "REFUND_RECEIVED") || order.transferClaims.some(claim => claim.status !== "CONFIRMED"))
        fail("Сначала завершите проверку позднего перевода и открытых возвратов.");
      const allocated = await tx.orderPaidPart.aggregate({ where: { supplierOrderId: order.id, status: "ACCEPTED" }, _sum: { amountMinor: true } });
      const alreadyReturned = committed.filter(value => value.kind === "UNALLOCATED_TRANSFER").reduce((sum, value) => sum.plus(value.amountMinor), zero());
      // A P12 correction supersedes the previous allocations, not the shipment.
      // Even after expiry, money covering dispatched lines cannot be refunded as free credit.
      const protectedAmount = correctedCommitmentMinor(order) ?? allocated._sum.amountMinor ?? 0;
      const amount = confirmed.minus(protectedAmount).minus(alreadyReturned);
      if (amount.lte(0)) fail("Нет нераспределённой суммы для возврата.");
      await tx.orderManualReturn.create({ data: { supplierOrderId: order.id, kind: "UNALLOCATED_TRANSFER", status: "AGREED", reason: input.reason,
        amountMinor: amount, currency: order.currency, itemsSnapshot: [], requestedById: context.actorId, decidedAt: now, refundDueAt: manualRefundDeadline(now) } });
      return {};
    }
    if (!order.manualInvoiceDueAt || !order.manualReserveReleasedAt || !["AWAITING_PAYMENT", "CANCELLED"].includes(order.status) || order.paymentStatus !== "UNPAID" ||
      committed.some(value => value.status !== "REFUND_RECEIVED") || order.transferClaims.some(claim => claim.status !== "CONFIRMED") || confirmed.lte(refunded))
      fail("Сначала завершите проверку позднего перевода и открытых возвратов.");
    await stopUnshippedOrder(tx, order);
    await tx.orderManualReturn.create({ data: { supplierOrderId: order.id, kind: "CANCELLATION", status: "AGREED", reason: input.reason,
      amountMinor: confirmed.minus(refunded), currency: order.currency, itemsSnapshot: [], requestedById: context.actorId, decidedAt: now, refundDueAt: manualRefundDeadline(now) } });
    return { status: "CANCELLED" };
  }
  if (input.action === "REQUEST_RETURN") {
    if (committed.some(value => value.status !== "REFUND_RECEIVED")) fail("Сначала завершите текущее обращение по возврату.");
    if (confirmed.lte(refunded) || order.transferClaims.some(claim => claim.status !== "CONFIRMED")) fail("Сначала завершите проверку заявленных переводов.");
    let amount = zero();
    if (input.kind === "CANCELLATION") {
      if (order.status === "CANCELLED" || committed.some(value => !["OVERPAYMENT", "UNALLOCATED_TRANSFER", "PARTIAL_CANCELLATION", "PICKUP_DEFECT"].includes(value.kind))) fail("Отмена этого заказа уже недоступна.");
      if (input.items.length) fail("Отмена до отправки относится ко всему заказу.");
      const sent = await tx.shipment.count({ where: { supplierOrderId: order.id, OR: [{ dispatchedAt: { not: null } }, { status: { in: ["DISPATCHED", "IN_TRANSIT", "PARTIALLY_DELIVERED", "DELIVERED", "FAILED", "RETURNED"] } }] } });
      if (sent) fail("После отправки оформите возврат товара.");
      amount = confirmed.minus(refunded);
    } else if (input.kind === "PARTIAL_CANCELLATION") {
      amount = (await partialPickupPlan(tx, order, input.items)).amount;
    } else if (input.kind === "OVERPAYMENT") {
      if (input.items.length || order.status === "CANCELLED") fail("Для переплаты не выбирают товары.");
      amount = new Prisma.Decimal(summary.overpaidAmountMinor).minus(committed.filter(value => value.kind === "OVERPAYMENT").reduce((sum, value) => sum.plus(value.amountMinor), zero()));
    } else {
      if ((order.paymentStatus !== "PAID" && !order.items.some(item => item.paidPartQuantity?.gt(0))) || !input.items.length || new Set(input.items.map(item => item.orderItemId)).size !== input.items.length) fail("Выберите неповторяющиеся оплаченные позиции заказа.");
      const shipments = await tx.shipment.findMany({ where: { supplierOrderId: order.id, dispatchedAt: { not: null }, status: { not: "CANCELLED" } }, include: { items: true } });
      for (const line of input.items) {
        const item = order.items.find(item => item.id === line.orderItemId);
        if (!item || !item.acceptedQuantity.gt(0)) fail("Позиция не принадлежит согласованному заказу.");
        const previous = committed.filter(value => value.kind === "GOODS").flatMap(value => lines.parse(value.itemsSnapshot)).filter(value => value.orderItemId === item.id).reduce((sum, value) => sum.plus(value.quantity), zero());
        const sent = shipments.flatMap(value => value.items).filter(value => value.supplierOrderItemId === item.id).reduce((sum, value) => sum.plus(value.quantity), zero());
        const quantity = new Prisma.Decimal(line.quantity);
        if (quantity.lte(0) || previous.plus(quantity).gt(sent) || previous.plus(quantity).gt(item.acceptedQuantity)) fail("Количество возврата превышает отправленный товар с учётом прошлых возвратов.");
        amount = amount.plus(returnedLineAmount(item.totalPriceMinor, item.acceptedQuantity, previous, quantity));
      }
    }
    if (amount.lte(0) || refunded.plus(amount).gt(confirmed)) fail("Нет доступной подтверждённой суммы для этого возврата.");
    await tx.orderManualReturn.create({ data: { supplierOrderId: order.id, kind: input.kind, reason: input.reason,
      amountMinor: amount, currency: order.currency, itemsSnapshot: input.items, requestedById: context.actorId } });
    return {};
  }
  if (input.action === "PROPOSE_PICKUP_DEFECT_REDUCTION") {
    if (committed.some(value => value.status !== "REFUND_RECEIVED")) fail("Сначала завершите текущее обращение по заказу.");
    const items = input.items.map(line => ({ ...line, condition: "Брак до выдачи" }));
    const expired = order.pickupDefectWait?.status === "EXPIRED" ? order.pickupDefectWait : null;
    if (expired && (items.length !== 1 || items[0].orderItemId !== expired.orderItemId || !expired.quantity.eq(items[0].quantity)))
      fail("Предложите отмену только того товара и количества, которые были указаны в истёкшей замене.");
    const plan = await partialPickupPlan(tx, order, items);
    if (refunded.plus(plan.amount).gt(confirmed)) fail("Нет доступной подтверждённой суммы для этого возврата.");
    const itemsSnapshot = plan.updates.map(({ item, remaining }, index) => ({
      ...items[index], previousQuantity: item.acceptedQuantity.toString(), remainingQuantity: remaining.toString(),
    }));
    const reduction = await tx.orderManualReturn.create({ data: { supplierOrderId: order.id, kind: "PICKUP_DEFECT", reason: input.reason,
      amountMinor: plan.amount, currency: order.currency, itemsSnapshot, requestedById: context.actorId } });
    if (expired) {
      // The new defect proposal owns the handoff hold in the same transaction.
      await tx.pickupDefectWait.update({ where: { supplierOrderId: order.id }, data: { status: "SUPERSEDED_BY_REDUCTION" } });
      await tx.auditLog.create({ data: { ...context, action: "order.pickup_replacement.superseded_by_reduction", entityType: "SupplierOrder", entityId: order.id,
        after: { expiredRevision: expired.replacementRevision, orderItemId: expired.orderItemId, returnId: reduction.id } } });
    }
    return {};
  }
  if (!("returnId" in input)) fail("Неизвестное действие возврата.");
  const current = returns.find(value => value.id === input.returnId);
  if (!current) fail("Возврат не найден в этом заказе.");
  if (input.action === "WITHDRAW_PARTIAL_CANCELLATION") {
    if (current.kind !== "PARTIAL_CANCELLATION" || current.status !== "REQUESTED")
      fail("Отозвать можно только частичную отмену, которую поставщик ещё не рассмотрел.");
    await tx.orderManualReturn.update({ where: { id: current.id }, data: { status: "WITHDRAWAL_REQUESTED" } });
    return {};
  }
  if (input.action === "CONFIRM_PICKUP_RESUMPTION") {
    if (current.kind !== "PARTIAL_CANCELLATION" || current.status !== "WITHDRAWAL_REQUESTED")
      fail("Клиника ещё не отозвала запрос или поставщик уже подтвердил выдачу.");
    await assertPickupCanResume(tx, order);
    await tx.orderManualReturn.update({ where: { id: current.id }, data: { status: "WITHDRAWN", decidedAt: now } });
    return {};
  }
  if (input.action === "DECIDE_PICKUP_DEFECT_REDUCTION") {
    if (current.kind !== "PICKUP_DEFECT" || current.status !== "REQUESTED") fail("Предложение поставщика уже рассмотрено или недоступно.");
    let changes: Prisma.SupplierOrderUpdateInput = {};
    if (input.accepted) {
      const proposed = defectReturnLineSchema.array().parse(current.itemsSnapshot);
      const plan = await partialPickupPlan(tx, order, proposed);
      if (!plan.amount.eq(current.amountMinor) || plan.updates.some(({ item, remaining }, index) =>
        !item.acceptedQuantity.eq(proposed[index].previousQuantity) || !remaining.eq(proposed[index].remainingQuantity)))
        fail("Условия выдачи изменились. Обратитесь в поддержку.");
      // Payment already consumed these units. A defect reduction keeps them out of sale.
      changes = await applyPickupReduction(tx, order, plan, current.reason, false);
    }
    await tx.orderManualReturn.update({ where: { id: current.id }, data: { status: input.accepted ? "AGREED" : "DEFECT_PROPOSAL_DECLINED", decidedAt: now,
      refundDueAt: input.accepted ? manualRefundDeadline(now) : null } });
    return changes;
  }
  if (input.action === "DECIDE_RETURN") {
    if (current.status !== "REQUESTED" || current.kind === "PICKUP_DEFECT") fail("Заявка уже рассмотрена или решение должна принять клиника.");
    if (input.accepted && current.kind === "CANCELLATION") await stopUnshippedOrder(tx, order);
    const plan = input.accepted && current.kind === "PARTIAL_CANCELLATION" ? await partialPickupPlan(tx, order, lines.parse(current.itemsSnapshot)) : null;
    if (plan && !plan.amount.eq(current.amountMinor)) fail("Сумма возврата изменилась. Отклоните заявку и проверьте состав заказа.");
    const partial = plan ? await applyPickupReduction(tx, order, plan, input.reason, true) : null;
    await tx.orderManualReturn.update({ where: { id: current.id }, data: { status: input.accepted ? "AGREED" : "REJECTED", decisionReason: input.reason, decidedAt: now,
      refundDueAt: input.accepted && current.kind !== "GOODS" ? manualRefundDeadline(now) : null } });
    return partial ?? (input.accepted && current.kind === "CANCELLATION" ? { status: "CANCELLED" } : {});
  }
  if (input.action === "SEND_RETURN_GOODS") {
    if (current.kind !== "GOODS" || current.status !== "AGREED") fail("Отправка доступна после согласования возврата товара.");
    await tx.orderManualReturn.update({ where: { id: current.id }, data: { status: "GOODS_SENT", goodsSentAt: now } });
  } else if (input.action === "RECEIVE_RETURN_GOODS") {
    if (current.status !== "GOODS_SENT") fail("Сначала клиника должна подтвердить отправку товара.");
    // Receipt is evidence only. Quarantine/inspection determines later restocking.
    await tx.orderManualReturn.update({ where: { id: current.id }, data: { status: "GOODS_RECEIVED", goodsReceivedAt: now, refundDueAt: manualRefundDeadline(now) } });
  } else if (input.action === "SEND_MANUAL_REFUND") {
    if (current.status !== (current.kind === "GOODS" ? "GOODS_RECEIVED" : "AGREED")) fail("Возврат денег пока не согласован или товар не получен.");
    const doc = await tx.document.findFirst({ where: { id: input.documentId, supplierOrderId: order.id, ownerOrganizationId: order.supplierOrganizationId,
      kind: "PAYMENT_PROOF", source: "UPLOADED", status: { in: ["GENERATED", "SIGNED", "AWAITING_SIGNATURE"] }, immutableAt: { not: null }, storageKey: { not: null } } });
    if (!doc || doc.refundId || doc.paymentIntentId || doc.shipmentId || (doc.checkoutId && doc.checkoutId !== order.checkoutId) || !doc.amountMinor?.eq(current.amountMinor) || doc.currency !== order.currency) fail("Загрузите квитанцию поставщика на согласованную сумму возврата этого заказа.");
    if (!await tx.uploadAsset.findFirst({ where: { storageKey: doc.storageKey!, organizationId: order.supplierOrganizationId, checksumSha256: doc.checksumSha256 ?? "", status: "CLEAN" } })) fail("Файл квитанции не прошёл проверку.");
    if (returns.some(value => value.refundDocumentId === doc.id) || order.transferClaims.some(value => value.documentId === doc.id)) fail("Эта квитанция уже использована.");
    await escalateManualRefund(tx, order, current, now);
    await tx.orderManualReturn.update({ where: { id: current.id }, data: { status: "REFUND_SENT", refundDocumentId: doc.id, refundSentAt: now } });
  } else if (input.action === "REPORT_MANUAL_REFUND_NOT_RECEIVED") {
    if (current.status !== "REFUND_SENT" || !current.refundDocumentId || !current.refundSentAt)
      fail("Сообщить о непоступлении можно после отправки возврата поставщиком.");
    const number = `MANUAL-REFUND-${current.id}`;
    if (await tx.supportTicket.findUnique({ where: { number }, select: { id: true } }))
      fail("Возврат уже передан оператору Market на сверку.");
    const subject = `Клиника не получила возврат по заказу ${order.orderNumber}`;
    const description = `Клиника сообщила, что возврат на сумму ${current.amountMinor.div(100).toFixed(2)} ${current.currency} не поступил. Проверьте квитанцию поставщика и уточните поступление денег у клиники.`;
    const ticket = await tx.supportTicket.create({ data: { number, organizationId: order.buyerOrganizationId,
      requesterId: context.actorId, category: "MANUAL_REFUND_NOT_RECEIVED", priority: "HIGH", subject, description, createdAt: now } });
    await tx.supportLink.createMany({ data: [
      { ticketId: ticket.id, entityType: "SupplierOrder", entityId: order.id, label: order.orderNumber },
      { ticketId: ticket.id, entityType: "Document", entityId: current.refundDocumentId, label: "Квитанция возврата" },
    ] });
    await tx.supportMessage.create({ data: { ticketId: ticket.id, authorId: context.actorId, body: description } });
    await tx.auditLog.create({ data: { ...context, action: "support.ticket.created", entityType: "SupportTicket",
      entityId: ticket.id, after: { number, category: ticket.category, orderId: order.id, returnId: current.id, documentId: current.refundDocumentId } } });
    await tx.outboxEvent.create({ data: { aggregateType: "SupportTicket", aggregateId: ticket.id, eventType: "SupportTicketCreated",
      payload: { ticketId: ticket.id, orderId: order.id, organizationId: order.buyerOrganizationId, ...await operatorAudience(tx) } } });
  } else if (input.action === "RECEIVE_MANUAL_REFUND") {
    if (current.status !== "REFUND_SENT") fail("Поставщик ещё не подтвердил отправку денег.");
    await tx.orderManualReturn.update({ where: { id: current.id }, data: { status: "REFUND_RECEIVED", refundReceivedAt: now } });
    if (order.status === "CANCELLED" && confirmed.eq(committed.filter(value => value.status === "REFUND_RECEIVED" || value.id === current.id).reduce((sum, value) => sum.plus(value.amountMinor), zero()))) return { paymentStatus: "REFUNDED" };
  } else fail("Недопустимое действие возврата.");
  return {};
}
