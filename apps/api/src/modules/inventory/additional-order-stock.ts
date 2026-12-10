import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { usableLotWhere } from "./lot-eligibility";

type StockTarget = {
  balanceId: string;
  supplierOrganizationId: string;
  warehouseId: string;
  productVariantId: string;
  offerId?: string;
  quantity: Prisma.Decimal;
  lotId?: string | null;
  manualOnly?: boolean;
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
};

/** The caller holds the inventory balance lock and links the consumption to its business event. */
export async function consumeAdditionalOrderStock(tx: Prisma.TransactionClient, target: StockTarget, conflictCode: string) {
  const { balanceId, supplierOrganizationId, warehouseId, productVariantId, quantity } = target;
  const fail = (message: string): never => { throw new ConflictException({ code: conflictCode, message }); };
  const at = new Date();
  const balance = await tx.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId }, include: { warehouse: { select: { status: true } } } });
  if (balance.supplierOrganizationId !== supplierOrganizationId || balance.warehouseId !== warehouseId ||
      balance.productVariantId !== productVariantId || (target.offerId && balance.offerId && balance.offerId !== target.offerId) ||
      (target.manualOnly && (balance.source !== "MANUAL" || balance.warehouse.status !== "ACTIVE")))
    fail("Складской остаток не соответствует исходной позиции.");
  if (balance.freshnessStatus !== "FRESH" || balance.freshnessExpiresAt && balance.freshnessExpiresAt <= at)
    fail("Обновите сведения об остатке перед подтверждением товара.");
  if (balance.quantityAvailable.lt(quantity) || balance.quantityOnHand.minus(balance.quantityReserved).minus(balance.safetyStock).lt(quantity))
    fail("Недостаточно доступного остатка. Другие резервы сохранены.");
  const lot = target.lotId === null ? null : await tx.inventoryLot.findFirst({
    where: { ...(target.lotId ? { id: target.lotId } : {}), inventoryBalanceId: balance.id, supplierOrganizationId, warehouseId, productVariantId,
      ...usableLotWhere(at), quantityAvailable: { gte: quantity }, AND: target.offerId ? [{ OR: [{ offerId: null }, { offerId: target.offerId }] }] : undefined },
    orderBy: [{ expirationDate: { sort: "asc", nulls: "last" } }, { id: "asc" }],
  });
  if (!lot && (target.lotId || await tx.inventoryLot.count({ where: { inventoryBalanceId: balance.id } })))
    fail("Ни одна пригодная складская партия не покрывает необходимое количество.");
  if (lot) {
    await tx.$queryRaw`SELECT id FROM "InventoryLot" WHERE id = ${lot.id}::uuid FOR UPDATE`;
    const updated = await tx.inventoryLot.updateMany({ where: { id: lot.id, version: lot.version, ...usableLotWhere(new Date()),
      quantityAvailable: { gte: quantity }, quantityOnHand: { gte: quantity.plus(lot.quantityReserved) } },
      data: { quantityOnHand: { decrement: quantity }, quantityAvailable: { decrement: quantity }, version: { increment: 1 },
        ...(lot.quantityOnHand.eq(quantity) ? { status: "DEPLETED" } : {}) } });
    if (updated.count !== 1) fail("Складская партия изменилась. Проверьте остаток.");
  }
  const remaining = balance.quantityAvailable.minus(quantity);
  const changed = await tx.inventoryBalance.updateMany({ where: { id: balance.id, version: balance.version,
    quantityAvailable: { gte: quantity }, quantityOnHand: { gte: quantity.plus(balance.quantityReserved).plus(balance.safetyStock) } },
    data: { quantityOnHand: { decrement: quantity }, quantityAvailable: { decrement: quantity }, version: { increment: 1 },
      availabilityStatus: remaining.gt(0) ? "IN_STOCK" : "OUT_OF_STOCK" } });
  if (changed.count !== 1) fail("Остаток изменился. Проверьте наличие товара.");
  const reservation = await tx.inventoryReservation.create({ data: { inventoryBalanceId: balance.id, inventoryLotId: lot?.id ?? null,
    supplierOrganizationId, warehouseId, productVariantId, quantity, status: "CONSUMED", expiresAt: at,
    referenceType: target.referenceType, referenceId: target.referenceId, idempotencyKey: target.idempotencyKey } });
  await tx.outboxEvent.create({ data: { aggregateType: "InventoryBalance", aggregateId: balance.id, eventType: "InventoryBalanceChanged",
    payload: { supplierOrganizationId, balanceId: balance.id, quantityAvailable: remaining.toString() } } });
  return reservation;
}
