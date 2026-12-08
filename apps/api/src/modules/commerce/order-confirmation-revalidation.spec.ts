import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { revalidateOrderConfirmation } from "./order-confirmation-revalidation";
const d = (value: number) => new Prisma.Decimal(value);

function fixture() {
  const now = new Date("2026-11-24T06:00:00Z");
  const pricing = { unitPriceMinor: "100", totalPriceMinor: "200", quantity: "2", currency: "KZT", source: "BASE", ruleId: "price", minimumOrderQuantity: "1", orderIncrement: "1", availableQuantity: "10", fulfillmentStatus: "AVAILABLE", resolvedAt: now.toISOString(), offerVersion: 1 };
  const item = { id: "item", offerId: "offer", warehouseId: "warehouse", productVariantId: "variant", quantity: d(2), unitPriceMinor: d(100), totalPriceMinor: d(200), currency: "KZT", offerSnapshot: { pricing }, giftForItemId: null,
    reservation: { id: "old", status: "EXPIRED", expiresAt: new Date(0), externalReservation: null } };
  const order = { id: "order", version: 2, supplierOrganizationId: "supplier", items: [item] };
  const balance = { id: "balance", version: 2, offerId: "offer", quantityAvailable: d(10), warehouse: { status: "ACTIVE" }, freshnessStatus: "FRESH", freshnessExpiresAt: new Date(now.getTime() + 3600000), source: "MANUAL" };
  const tx = { $queryRaw: vi.fn(async () => []), inventoryBalance: { findMany: vi.fn(async () => [balance]), findFirst: vi.fn(async () => balance), updateMany: vi.fn(async () => ({ count: 1 })), update: vi.fn() },
    inventoryReservation: { update: vi.fn(), create: vi.fn(async () => ({ id: "new" })) }, supplierOrderItem: { update: vi.fn() },
    supplierOffer: { findFirst: vi.fn(async () => ({ id: "offer" })) }, freshnessPolicy: { findFirst: vi.fn(async () => null) },
    inventoryLot: { findFirst: vi.fn(async () => null), count: vi.fn(async () => 0) }, auditLog: { create: vi.fn() }, outboxEvent: { create: vi.fn() } };
  const inventory = { releaseReservationInTransaction: vi.fn() }, resolve = vi.fn(async () => ({ pricingSnapshot: pricing })), allowed = vi.fn();
  const run = () => revalidateOrderConfirmation(tx as never, order as never, inventory as never, { organizationId: "supplier", actorId: "actor" }, resolve as never, allowed, now);
  return { run, tx, item, pricing, balance, resolve, inventory, allowed };
}
describe("confirmation revalidation", () => {
  it("recreates an expired local hold without rewriting price or quantity", async () => {
    const f = fixture(); await f.run();
    expect(f.inventory.releaseReservationInTransaction).not.toHaveBeenCalled();
    expect(f.tx.inventoryReservation.create).toHaveBeenCalledWith({ data: expect.objectContaining({ supplierOrderItemId: "item", quantity: d(2), expiresAt: new Date("2026-11-24T06:30:00Z") }) });
    expect(f.tx.supplierOrderItem.update).toHaveBeenCalledWith({ where: { id: "item" }, data: { inventoryLotId: null } });
    expect(f.allowed).toHaveBeenCalledWith("offer", "warehouse", null);
  });
  it("releases an active hold once before checking available stock", async () => {
    const f = fixture(); f.item.reservation.status = "ACTIVE"; await f.run();
    expect(f.inventory.releaseReservationInTransaction).toHaveBeenCalledTimes(1);
  });
  it("rejects a changed price before acquiring any new hold", async () => {
    const f = fixture(); f.resolve.mockResolvedValue({ pricingSnapshot: { ...f.pricing, unitPriceMinor: "101" } });
    await expect(f.run()).rejects.toThrow("актуализация цены");
    expect(f.tx.inventoryReservation.create).not.toHaveBeenCalled();
  });
  it("rejects stale stock and a competing stock acquisition", async () => {
    const stale = fixture(); stale.balance.freshnessStatus = "STALE";
    await expect(stale.run()).rejects.toThrow("актуальный остаток");
    const race = fixture(); race.tx.inventoryBalance.updateMany.mockResolvedValue({ count: 0 });
    await expect(race.run()).rejects.toThrow("Недостаточно товара");
    expect(race.tx.inventoryReservation.create).not.toHaveBeenCalled();
  });
  it("retains compliance rejection", async () => {
    const f = fixture(); f.allowed.mockRejectedValue(new Error("Compliance denied"));
    await expect(f.run()).rejects.toThrow("Compliance denied");
    expect(f.tx.inventoryReservation.create).not.toHaveBeenCalled();
  });
});
