import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { InventoryService } from "../inventory/inventory.service";
import { lockInventoryBalances, usableLotWhere } from "../inventory/lot-eligibility";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";
import { cartItemSnapshot, compareCartLineSnapshots } from "./commerce-rules";
import type { resolveCartOffer } from "./resolve-cart-offer";

type Order = Prisma.SupplierOrderGetPayload<{ include: { items: { include: { reservation: { include: { externalReservation: true } } } } } }>;
const record = (value: Prisma.JsonValue): Prisma.JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value : {};

/** Runs under the order lock and Serializable transaction; any failed check rolls back all released holds. */
export async function revalidateOrderConfirmation(tx: Prisma.TransactionClient, order: Order,
  inventory: Pick<InventoryService, "releaseReservationInTransaction">, context: SupplierActorContext,
  resolve: (offerId: string, quantity: number, itemId: string) => ReturnType<typeof resolveCartOffer>,
  assertAllowed: (offerId: string, warehouseId: string, lotId: string | null) => Promise<unknown>, now = new Date()) {
  const external = order.items.some(item => item.reservation?.externalReservation);
  if (external) {
    // External holds cannot be recreated by a local stock mutation.
    if (order.items.some(item => !item.reservation || item.reservation.status !== "ACTIVE" || item.reservation.expiresAt <= now ||
      (item.reservation.externalReservation && item.reservation.externalReservation.status !== "ACTIVE")))
      throw new ConflictException("Требуется актуализация внешнего резерва поставщика");
  }
  const balances = await tx.inventoryBalance.findMany({ where: { supplierOrganizationId: order.supplierOrganizationId,
    OR: order.items.map(item => ({ warehouseId: item.warehouseId, productVariantId: item.productVariantId })) } });
  await lockInventoryBalances(tx, balances.map(balance => balance.id));
  for (const item of external ? [] : order.items) {
    if (!item.reservation) continue;
    if (item.reservation.status === "CONSUMED") throw new ConflictException("Резерв уже исполнен. Обновите заказ");
    if (item.reservation.status === "ACTIVE") await inventory.releaseReservationInTransaction(tx, item.reservation.id, context);
    await tx.inventoryReservation.update({ where: { id: item.reservation.id }, data: { supplierOrderItemId: null } });
  }
  for (const item of order.items.filter(row => !row.giftForItemId)) {
    const current = await resolve(item.offerId, Number(item.quantity), item.id);
    const previous = cartItemSnapshot({ ...item, pricingSnapshot: record(item.offerSnapshot).pricing });
    const changes = compareCartLineSnapshots(previous, current.pricingSnapshot);
    if (changes.some(change => change === "PRICE" || change === "OFFER_RULES"))
      throw new ConflictException("Требуется актуализация цены или условий. Отправьте клинике предложение изменений");
  }
  if (external) return;
  for (const item of order.items) {
    const balance = await tx.inventoryBalance.findFirst({ where: { supplierOrganizationId: order.supplierOrganizationId,
      warehouseId: item.warehouseId, productVariantId: item.productVariantId }, include: { warehouse: true } });
    if (!balance || balance.warehouse.status !== "ACTIVE" || balance.offerId && balance.offerId !== item.offerId)
      throw new ConflictException("Требуется актуализация склада позиции");
    const policy = await tx.freshnessPolicy.findFirst({ where: { scopeKey: { in: ["global", order.supplierOrganizationId] }, source: balance.source, dataType: "INVENTORY", status: "ACTIVE" }, orderBy: [{ priority: "asc" }, { supplierOrganizationId: { sort: "desc", nulls: "last" } }] });
    const threshold = policy?.staleAfterMinutes ?? (["API", "ERP"].includes(balance.source) ? 15 : balance.source === "IMPORT" ? 1440 : 2880);
    const freshUntil = balance.freshnessExpiresAt ?? (balance.lastSuccessfulSyncAt ? new Date(balance.lastSuccessfulSyncAt.getTime() + threshold * 60000) : null);
    if (balance.freshnessStatus !== "FRESH" || !freshUntil || freshUntil <= now)
      throw new ConflictException("Подтвердите актуальный остаток перед подтверждением заказа");
    const offer = await tx.supplierOffer.findFirst({ where: { id: item.offerId, supplierOrganizationId: order.supplierOrganizationId, status: "ACTIVE" } });
    if (!offer) throw new ConflictException("Предложение больше недоступно. Отправьте клинике изменения");
    const lot = await tx.inventoryLot.findFirst({ where: { inventoryBalanceId: balance.id, ...usableLotWhere(now), quantityAvailable: { gte: item.quantity } }, orderBy: [{ expirationDate: { sort: "asc", nulls: "last" } }, { id: "asc" }] });
    if (!lot && await tx.inventoryLot.count({ where: { inventoryBalanceId: balance.id } })) throw new ConflictException("Нет пригодной партии для количества заказа");
    await assertAllowed(item.offerId, item.warehouseId, lot?.id ?? null);
    const changed = await tx.inventoryBalance.updateMany({ where: { id: balance.id, version: balance.version, quantityAvailable: { gte: item.quantity } }, data: { quantityAvailable: { decrement: item.quantity }, quantityReserved: { increment: item.quantity }, version: { increment: 1 } } });
    if (changed.count !== 1) throw new ConflictException("Недостаточно товара. Отправьте клинике предложение изменений");
    if (lot) {
      const changedLot = await tx.inventoryLot.updateMany({ where: { id: lot.id, ...usableLotWhere(now), quantityAvailable: { gte: item.quantity } }, data: { quantityAvailable: { decrement: item.quantity }, quantityReserved: { increment: item.quantity } } });
      if (changedLot.count !== 1) throw new ConflictException("Остаток партии изменился");
    }
    const reservation = await tx.inventoryReservation.create({ data: { inventoryBalanceId: balance.id, inventoryLotId: lot?.id ?? null,
      supplierOrganizationId: order.supplierOrganizationId, warehouseId: item.warehouseId, productVariantId: item.productVariantId,
      quantity: item.quantity, expiresAt: new Date(now.getTime() + 30 * 60000), supplierOrderItemId: item.id,
      idempotencyKey: `confirmation:${order.id}:${order.version}:${item.id}`, referenceType: "ORDER_CONFIRMATION", referenceId: order.id } });
    await tx.supplierOrderItem.update({ where: { id: item.id }, data: { inventoryLotId: lot?.id ?? null } });
    const available = balance.quantityAvailable.minus(item.quantity);
    await tx.inventoryBalance.update({ where: { id: balance.id }, data: { availabilityStatus: available.lte(0) ? "OUT_OF_STOCK" : available.lte(5) ? "LOW_STOCK" : "IN_STOCK" } });
    await tx.auditLog.create({ data: { ...context, action: "order.reservation.revalidated", entityType: "SupplierOrder", entityId: order.id, after: { itemId: item.id, reservationId: reservation.id } } });
    await tx.outboxEvent.create({ data: { aggregateType: "InventoryReservation", aggregateId: reservation.id, eventType: "InventoryReserved", payload: { supplierOrganizationId: order.supplierOrganizationId, reservationId: reservation.id, balanceId: balance.id, quantity: item.quantity.toString() } } });
  }
}
