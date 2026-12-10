import { Prisma } from "@prisma/client";
import type { DiscrepancyResupply } from "@marketplace/schemas";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";
import { lockInventoryBalances } from "../inventory/lot-eligibility";
import { consumeAdditionalOrderStock } from "../inventory/additional-order-stock";
import type { ResupplySource } from "./order-resupply.rules";

/** Additional physical goods, never a second consumption of the paid order reservation. */
export async function consumeResupplyInventory(tx: Prisma.TransactionClient, source: ResupplySource,
  lines: DiscrepancyResupply["lines"], replacementId: string, claimId: string, context: SupplierActorContext) {
  const selected = lines.map(line => ({ line, original: source.items.find(item => item.id === line.shipmentItemId)! }));
  await lockInventoryBalances(tx, selected.map(({ original }) => original.supplierOrderItem.reservation!.inventoryBalanceId));
  const result: Array<{ supplierOrderItemId: string; quantity: Prisma.Decimal; resupplyReservationId: string }> = [];
  for (const { line, original } of selected.sort((a, b) => a.original.supplierOrderItem.reservation!.inventoryBalanceId.localeCompare(b.original.supplierOrderItem.reservation!.inventoryBalanceId))) {
    const paid = original.supplierOrderItem.reservation!;
    const quantity = new Prisma.Decimal(line.quantity);
    const reservation = await consumeAdditionalOrderStock(tx, {
      balanceId: paid.inventoryBalanceId, supplierOrganizationId: context.organizationId, warehouseId: source.warehouseId,
      productVariantId: original.supplierOrderItem.productVariantId, quantity, referenceType: "ORDER_RESUPPLY",
      referenceId: replacementId, idempotencyKey: `resupply:${claimId}:${original.supplierOrderItemId}`,
    }, "ORDER_DISCREPANCY_CONFLICT");
    await tx.auditLog.create({ data: { ...context, action: "inventory.resupply_consumed", entityType: "InventoryReservation", entityId: reservation.id,
      after: { shipmentId: replacementId, discrepancyId: claimId, sourceShipmentId: source.id, balanceId: reservation.inventoryBalanceId,
        lotId: reservation.inventoryLotId, quantity: quantity.toString(), originalReservationId: paid.id } } });
    result.push({ supplierOrderItemId: original.supplierOrderItemId, quantity, resupplyReservationId: reservation.id });
  }
  return result;
}
