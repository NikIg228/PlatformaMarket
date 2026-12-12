import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { manualInvoiceHoldEnd } from "../inventory/manual-invoice-reservation";
import { lotIsUsable } from "../inventory/lot-eligibility";
import { returnedLineAmount } from "./order-manual-return";
import { supplierOrderPayableMinor } from "./order-proposal-payment";
import type { Order } from "./order-workflow.service";

const zero = new Prisma.Decimal(0);
type Shipment = { dispatchedAt: Date | null; status: string; resupplyDiscrepancyId: string | null;
  items: { supplierOrderItemId: string; quantity: Prisma.Decimal }[] };
export function handedAmounts(order: Pick<Order, "items" | "subtotalAmountMinor" | "deliveryRecipient" | "deliveryAmountMinor">,
  shipments: Shipment[], actual: bigint) {
  const handed = new Map<string, Prisma.Decimal>();
  for (const shipment of shipments) {
    if (shipment.resupplyDiscrepancyId || !(shipment.dispatchedAt || ["DISPATCHED", "IN_TRANSIT", "PARTIALLY_DELIVERED", "DELIVERED", "FAILED"].includes(shipment.status))) continue;
    for (const line of shipment.items) {
      const key = line.supplierOrderItemId;
      handed.set(key, (handed.get(key) ?? zero).plus(line.quantity));
    }
  }
  const total = BigInt(supplierOrderPayableMinor(order));
  let sent = handed.size ? total - BigInt(order.subtotalAmountMinor.toString()) : 0n;
  for (const item of order.items) {
    const qty = handed.get(item.id);
    if (!qty) continue;
    if (qty.gt(item.acceptedQuantity)) throw new ConflictException("Проверьте количество переданного товара");
    sent += BigInt(returnedLineAmount(item.totalPriceMinor, item.acceptedQuantity, zero, qty).toFixed(0));
  }
  if (sent > total) throw new ConflictException("Проверьте стоимость переданного товара");
  const debt = sent > actual ? sent - actual : 0n;
  const remaining = total > actual ? total - actual : 0n;
  return { handed, amounts: { handedMinor: String(sent), debtMinor: String(debt), unshippedMinor: String(remaining - debt) } };
}

// Caller locks the order, then all balances in canonical order. Restore only the
// consumed delta. An existing active reserve was never removed from on-hand.
export async function restoreUnshipped(tx: Prisma.TransactionClient, order: Order,
  handed: Map<string, Prisma.Decimal>, now: Date, release = false) {
  const end = manualInvoiceHoldEnd(order);
  const keep = !release && !!end && !order.manualReserveReleasedAt && end > now;
  for (const item of order.items) {
    if (!item.acceptedQuantity.gt(0)) continue;
    const sent = handed.get(item.id) ?? zero;
    const consumed = order.paymentStatus === "PAID" ? item.acceptedQuantity : item.paidPartQuantity;
    const restore = consumed.minus(sent);
    const stillHere = item.acceptedQuantity.minus(sent);
    if (restore.lt(0)) throw new ConflictException("Проверьте движения по партии");
    if (!sent.eq(item.paidPartQuantity)) await tx.supplierOrderItem.update({ where: { id: item.id }, data: { paidPartQuantity: sent } });
    if (stillHere.eq(0)) continue;
    const r = item.reservation;
    if (!r || r.externalReservation || r.warehouseId !== item.warehouseId ||
        (r.status === "ACTIVE" && !r.quantity.eq(item.acceptedQuantity.minus(consumed))) ||
        (r.status === "CONSUMED" && !consumed.eq(item.acceptedQuantity)) ||
        (keep && !["CONSUMED","ACTIVE"].includes(r.status)))
      throw new ConflictException("Резерв изменился. Требуется сверка со складом");
    const active = r.status === "ACTIVE" ? r.quantity : zero;
    const reserved = keep ? stillHere : zero;
    const delta = reserved.minus(active);
    const usable = !r.inventoryLot || lotIsUsable(r.inventoryLot, now, restore.gt(0));
    const movement = { quantityOnHand: { increment: restore }, quantityReserved: { increment: delta },
      quantityAvailable: { increment: usable ? restore.minus(delta) : zero }, version: { increment: 1 } };
    const balance = await tx.inventoryBalance.update({ where: { id: r.inventoryBalanceId,
      supplierOrganizationId: order.supplierOrganizationId, warehouseId: item.warehouseId }, data: movement });
    if (balance.quantityReserved.lt(0) || balance.quantityAvailable.lt(0) || balance.quantityOnHand.lt(balance.quantityReserved))
      throw new ConflictException("Недостаточно товара для восстановления резерва");
    await tx.inventoryBalance.update({ where: { id: balance.id }, data: { availabilityStatus: balance.quantityAvailable.gt(0) ? "IN_STOCK" : "OUT_OF_STOCK" } });
    if (r.inventoryLotId) await tx.inventoryLot.update({ where: { id: r.inventoryLotId,
      inventoryBalanceId: balance.id, supplierOrganizationId: order.supplierOrganizationId, version: r.inventoryLot!.version },
      data: { ...movement, ...(usable ? { status: "ACTIVE" } : {}) } });
    await tx.inventoryReservation.update({ where: { id: r.id }, data: { quantity: stillHere,
      status: keep ? "ACTIVE" : "EXPIRED", ...(keep ? { expiresAt: end } : {}) } });
  }
  await tx.shipment.updateMany({ where: { supplierOrderId: order.id, dispatchedAt: null,
    status: { in: ["DRAFT","PLANNED","PACKING","READY"] } }, data: { status: "CANCELLED", version: { increment: 1 } } });
  await tx.orderPaidPart.updateMany({ where: { supplierOrderId: order.id, status: { in: ["PENDING", "ACCEPTED"] } }, data: { status: "SUPERSEDED" } });
  return keep ? null : order.manualReserveReleasedAt ?? now;
}
