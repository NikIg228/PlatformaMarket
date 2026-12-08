import type { Prisma } from "@prisma/client";

export function shipmentCovered(order: { paymentStatus: string; items: Array<{ id: string; paidPartQuantity: Prisma.Decimal }> },
  shipment: { resupplyDiscrepancyId?: string | null; items: Array<{ supplierOrderItemId: string; quantity: Prisma.Decimal }> }) {
  return order.paymentStatus === "PAID" || (order.paymentStatus === "UNPAID" && !shipment.resupplyDiscrepancyId && shipment.items.length > 0 &&
    shipment.items.every(line => order.items.some(item => item.id === line.supplierOrderItemId && item.paidPartQuantity?.gte(line.quantity))));
}
