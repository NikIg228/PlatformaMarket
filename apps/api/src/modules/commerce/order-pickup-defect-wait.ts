import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { closedReturnStatuses, orderProposalSnapshotSchema, type OrderWorkflowCommand } from "@marketplace/schemas";
import { consumeAdditionalOrderStock } from "../inventory/additional-order-stock";
import { assertShipmentLotsUsable, lockInventoryBalances } from "../inventory/lot-eligibility";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";
import { canRequestPartialPickupCancellation } from "./order-manual-return";
import type { Order } from "./order-workflow.service";

type WaitCommand = Extract<OrderWorkflowCommand, { action: "PROPOSE_PICKUP_DEFECT_WAIT" | "DECIDE_PICKUP_DEFECT_WAIT" | "SECURE_PICKUP_DEFECT_STOCK" }>;
const fail = (message: string): never => { throw new ConflictException(message); };

export async function assertPaidDefectPickup(tx: Prisma.TransactionClient, order: Order) {
  const shipments = await tx.shipment.findMany({ where: { supplierOrderId: order.id }, select: { method: true, status: true, dispatchedAt: true } });
  const snapshot = orderProposalSnapshotSchema.safeParse(order.agreedProposalSnapshot);
  if (!snapshot.success || snapshot.data.proposal.delivery.method !== "PICKUP" ||
      !canRequestPartialPickupCancellation({ ...order, shipments }))
    return fail("Изменение доступно до выдачи полностью оплаченного самовывоза.");
  if (await tx.document.count({ where: { supplierOrderId: order.id, kind: "WAYBILL", immutableAt: { not: null } } }))
    fail("По выдаче уже оформлена накладная. Для изменения обратитесь в поддержку.");
  return new Date(snapshot.data.proposal.delivery.readyAt);
}

export function paidDefectItem(order: Order, itemId: string, quantity: Prisma.Decimal) {
  const item = order.items.find(value => value.id === itemId);
  const reservation = item?.reservation;
  if (!item || !quantity.gt(0) || quantity.gt(item.acceptedQuantity) || !reservation ||
      reservation.status !== "CONSUMED" || reservation.externalReservation || !reservation.quantity.eq(item.acceptedQuantity) ||
      reservation.inventoryLotId !== item.inventoryLotId || reservation.warehouseId !== item.warehouseId)
    return fail("Проверьте оплаченное количество и исходное складское списание.");
  return { item, reservation };
}

/** The workflow owns order locking, permissions, versioning and durable command replay. */
export async function pickupDefectWait(tx: Prisma.TransactionClient, order: Order, input: WaitCommand, context: SupplierActorContext, now: Date) {
  const current = order.pickupDefectWait;
  if (input.action === "PROPOSE_PICKUP_DEFECT_WAIT") {
    if (current || await tx.orderManualReturn.count({ where: { supplierOrderId: order.id, status: { notIn: closedReturnStatuses } } }))
      fail("По заказу уже есть решение об ожидании или открыто обращение.");
    const originalReadyAt = await assertPaidDefectPickup(tx, order);
    const proposedReadyAt = new Date(input.readyAt);
    if (proposedReadyAt <= originalReadyAt || proposedReadyAt <= now) fail("Укажите будущую дату позже согласованного срока готовности.");
    const quantity = new Prisma.Decimal(input.quantity);
    const { reservation } = paidDefectItem(order, input.orderItemId, quantity);
    const balance = await tx.inventoryBalance.findFirst({ where: { id: reservation.inventoryBalanceId, supplierOrganizationId: order.supplierOrganizationId,
      source: "MANUAL", warehouse: { status: "ACTIVE" } }, select: { id: true } });
    if (!balance) fail("Для ожидания нужен действующий локальный складской остаток.");
    await tx.pickupDefectWait.create({ data: { supplierOrderId: order.id, orderItemId: input.orderItemId, quantity,
      reason: input.reason, originalReadyAt, proposedReadyAt } });
    return;
  }
  if (!current || current.replacement) return fail("Предложение об ожидании не найдено.");
  if (input.action === "DECIDE_PICKUP_DEFECT_WAIT") {
    if (current.status !== "PROPOSED") fail("Предложение уже рассмотрено.");
    if (input.accepted) {
      if (current.proposedReadyAt <= now) fail("Предложенная дата уже прошла. Обратитесь в поддержку.");
      const original = await assertPaidDefectPickup(tx, order);
      if (original.getTime() !== current.originalReadyAt.getTime()) fail("Исходный срок изменился. Обратитесь в поддержку.");
      paidDefectItem(order, current.orderItemId, current.quantity);
    }
    await tx.pickupDefectWait.update({ where: { supplierOrderId: order.id }, data: input.accepted
      ? { status: "AWAITING_STOCK", acceptedAt: now } : { status: "DECLINED" } });
    return;
  }
  if (current.status !== "AWAITING_STOCK") fail("Закрепление доступно после согласия клиники.");
  await assertPaidDefectPickup(tx, order);
  const { item, reservation } = paidDefectItem(order, current.orderItemId, current.quantity);
  const paidLines = order.items.filter(line => line.acceptedQuantity.gt(0));
  await lockInventoryBalances(tx, paidLines.flatMap(line => line.reservation ? [line.reservation.inventoryBalanceId] : []));
  await assertShipmentLotsUsable(tx, order.supplierOrganizationId, paidLines);
  const replacement = await consumeAdditionalOrderStock(tx, {
    balanceId: reservation.inventoryBalanceId, supplierOrganizationId: order.supplierOrganizationId, warehouseId: item.warehouseId,
    productVariantId: item.productVariantId, lotId: item.inventoryLotId, quantity: current.quantity,
    manualOnly: true, referenceType: "PICKUP_DEFECT_WAIT", referenceId: order.id, idempotencyKey: `pickup-defect-wait:${order.id}`,
  }, "PICKUP_DEFECT_STOCK_CONFLICT");
  await tx.pickupDefectWait.update({ where: { supplierOrderId: order.id }, data: { status: "STOCK_SECURED", stockSecuredAt: now } });
  await tx.auditLog.create({ data: { ...context, action: "inventory.pickup_defect_replacement_consumed", entityType: "InventoryReservation", entityId: replacement.id,
    after: { orderId: order.id, orderItemId: item.id, originalReservationId: reservation.id, quantity: current.quantity.toString() } } });
}
