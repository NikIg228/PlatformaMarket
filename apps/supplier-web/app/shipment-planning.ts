import type { ShipmentOrder } from "./shipment-panel";

export function shipmentPlanning(order: ShipmentOrder, selectedWarehouseId: string) {
  const partial = order.paymentStatus === "UNPAID";
  const mayReplanReturned = !partial && !order.items.some(item => Number(item.paidPartQuantity ?? 0) > 0);
  const closed = ["CANCELLED", "REJECTED", "DELIVERED", "RETURN_DISPUTE"].includes(order.status);
  const scaled = (quantity: string | null | undefined) => Math.round(Number(quantity ?? 0) * 1e6);
  const planned = new Map<string, number>();
  for (const shipment of order.shipments ?? []) {
    if (shipment.resupplyDiscrepancyId || shipment.status === "CANCELLED" || (mayReplanReturned && shipment.status === "RETURNED")) continue;
    for (const line of shipment.items) planned.set(line.supplierOrderItemId,
      (planned.get(line.supplierOrderItemId) ?? 0) + scaled(line.quantity));
  }
  const remaining = (closed ? [] : order.items).map(item => ({ item,
    quantity: (scaled(partial ? item.paidPartQuantity : item.acceptedQuantity) - (planned.get(item.id) ?? 0)) / 1e6,
  })).filter(line => line.quantity > 0);
  const warehouses = [...new Map(remaining.map(({ item }) => [item.warehouseId, item.warehouse])).entries()];
  const warehouseId = warehouses.some(([id]) => id === selectedWarehouseId) ? selectedWarehouseId : warehouses[0]?.[0] ?? "";
  return { warehouses, warehouseId, remainingItems: remaining.filter(({ item }) => item.warehouseId === warehouseId) };
}
