import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { lotIsUsable, usableLotWhere } from "../inventory/lot-eligibility";
import type { Order } from "./order-workflow.service";

export function unpaidOrderStock<T extends { acceptedQuantity: Prisma.Decimal; paidPartQuantity?: Prisma.Decimal }>(order: { items: T[]; supplierOrganizationId: string }) {
  return { ...order, items: order.items.map(item => ({ ...item, acceptedQuantity: item.acceptedQuantity.minus(item.paidPartQuantity ?? 0) })) };
}

/** The caller holds all affected inventory balance locks. */
export async function canUseOrderStock(tx: Prisma.TransactionClient, order: Pick<Order, "items" | "supplierOrganizationId">, now: Date) {
  const items = order.items.filter(item => item.acceptedQuantity.gt(0));
  if (!items.length) return false;
  const balances = new Map<string, Prisma.Decimal>();
  const lots = new Map<string, Prisma.Decimal>();
  for (const { reservation, acceptedQuantity, warehouseId } of items) {
    if (!reservation || reservation.status !== "ACTIVE" || reservation.expiresAt <= now || reservation.externalReservation ||
      !reservation.quantity.eq(acceptedQuantity) || reservation.warehouseId !== warehouseId ||
      (reservation.inventoryLotId && (!reservation.inventoryLot || !lotIsUsable(reservation.inventoryLot, now)))) return false;
    if (reservation.inventoryLot) {
      if (reservation.inventoryLot.inventoryBalanceId !== reservation.inventoryBalanceId || reservation.inventoryLot.warehouseId !== warehouseId)
        return false;
      const quantity = (lots.get(reservation.inventoryLot.id) ?? new Prisma.Decimal(0)).plus(acceptedQuantity);
      if (reservation.inventoryLot.quantityOnHand.lt(quantity) || reservation.inventoryLot.quantityReserved.lt(quantity)) return false;
      lots.set(reservation.inventoryLot.id, quantity);
    }
    const id = reservation.inventoryBalanceId;
    balances.set(id, (balances.get(id) ?? new Prisma.Decimal(0)).plus(acceptedQuantity));
  }
  const rows = await tx.inventoryBalance.findMany({ where: { id: { in: [...balances.keys()] }, supplierOrganizationId: order.supplierOrganizationId, warehouse: { status: "ACTIVE" } } });
  return rows.length === balances.size && rows.every(row => row.quantityOnHand.gte(balances.get(row.id)!) && row.quantityReserved.gte(balances.get(row.id)!));
}

export async function extendOrderStock(tx: Prisma.TransactionClient, order: Pick<Order, "items">, deadline: Date) {
  const ids = order.items.flatMap(item => item.acceptedQuantity.gt(0) && item.reservation?.status === "ACTIVE" ? [item.reservation.id] : []);
  await tx.inventoryReservation.updateMany({ where: { id: { in: ids }, status: "ACTIVE", externalReservation: { is: null } }, data: { expiresAt: deadline } });
}

export async function consumeOrderStock(tx: Prisma.TransactionClient, order: Pick<Order, "items" | "supplierOrganizationId">,
  selected?: ReadonlyMap<string, Prisma.Decimal>) {
  for (const item of order.items.filter(({ acceptedQuantity }) => acceptedQuantity.gt(0))) {
    const quantity = selected ? selected.get(item.id) : item.acceptedQuantity;
    if (!quantity) continue;
    const reservation = item.reservation;
    if (!reservation || reservation.status !== "ACTIVE" || !reservation.quantity.eq(item.acceptedQuantity) || quantity.gt(reservation.quantity)) throw new ConflictException("Активный резерв заказа изменился");
    if (reservation.externalReservation) throw new ConflictException("Внешние складские резервы не входят во внутреннюю схему оплаты");
    const balance = await tx.inventoryBalance.updateMany({ where: { id: reservation.inventoryBalanceId, quantityReserved: { gte: quantity }, quantityOnHand: { gte: quantity } }, data: { quantityReserved: { decrement: quantity }, quantityOnHand: { decrement: quantity }, version: { increment: 1 } } });
    if (balance.count !== 1) throw new ConflictException("Недостаточный резерв для подтверждения оплаты");
    if (reservation.inventoryLotId) {
      const lot = await tx.inventoryLot.updateMany({ where: { id: reservation.inventoryLotId, supplierOrganizationId: order.supplierOrganizationId,
        inventoryBalanceId: reservation.inventoryBalanceId, warehouseId: item.warehouseId, ...usableLotWhere(),
        quantityReserved: { gte: quantity }, quantityOnHand: { gte: quantity } }, data: { quantityReserved: { decrement: quantity }, quantityOnHand: { decrement: quantity }, version: { increment: 1 } } });
      if (lot.count !== 1) throw new ConflictException("Партия отозвана, просрочена или резерв изменился. Подтверждение остановлено; обратитесь в поддержку.");
      await tx.inventoryLot.updateMany({ where: { id: reservation.inventoryLotId, status: "ACTIVE", quantityOnHand: 0 }, data: { status: "DEPLETED", quantityAvailable: 0 } });
    }
    await tx.inventoryReservation.update({ where: { id: reservation.id }, data: quantity.eq(reservation.quantity) ? { status: "CONSUMED" } : { quantity: { decrement: quantity } } });
  }
}
