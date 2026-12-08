import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { resolveCartOffer } from "./resolve-cart-offer";
vi.mock("../../platform/config/environment", () => ({ environment: () => ({ DEPLOYMENT_PROFILE: "pilot" }) }));
const decimal = (value: string) => new Prisma.Decimal(value);
function fixture() {
  const offer = { id: "offer", version: 1, supplierOrganizationId: "supplier", saleUnitId: null, packagingId: null,
    packaging: null, baseUnitsPerSaleUnit: decimal("1"), minimumOrderQuantity: decimal("0.5"), orderIncrement: decimal("0.5"),
    publication: { allowedBuyerIds: [] as string[] },
    contractPrices: [{ id: "private", amountMinor: decimal("1"), currency: "KZT", minimumQuantity: decimal("1"), validFrom: new Date(0), validTo: null, priority: 1 }],
    priceTiers: [], prices: [{ id: "public", amountMinor: decimal("9007199254740993"), currency: "KZT", validFrom: new Date(0), validTo: null }],
    inventoryBalances: [{ id: "balance", warehouseId: "warehouse", quantityAvailable: decimal("10"), lots: [], _count: { lots: 0 } }] };
  const db = { supplierOffer: { findFirst: vi.fn().mockResolvedValue(offer) } };
  const agreements = { assertActive: vi.fn() };
  return { offer, db, agreements, run: (buyer: string = "buyer", quantity = 2.5) => resolveCartOffer(db as never, agreements, buyer, "offer", quantity, "KZT") };
}
describe("shared cart offer resolution", () => {
  it.each([0, -1, 100.000001, 101, 1e20, NaN, Infinity, 0.0000001])("rejects invalid quantity %s before pricing or stock lookup", async quantity => {
    const t = fixture();
    await expect(t.run("buyer", quantity)).rejects.toMatchObject({status:400});
    expect(t.db.supplierOffer.findFirst).not.toHaveBeenCalled();
  });
  it("allows exactly 100 while retaining minimum/step and stock checks", async () => {
    const t = fixture();
    expect((await t.run("buyer",100)).pricingSnapshot.fulfillmentStatus).toBe("INSUFFICIENT_STOCK");
  });
  it("rejects a missing clinic before looking up an offer", async () => {
    const t = fixture(); await expect(t.run("")).rejects.toMatchObject({ status: 403 });
    expect(t.db.supplierOffer.findFirst).not.toHaveBeenCalled();
  });
  it("organizational resolution retains private contracts and publication rules", async () => {
    const t = fixture(); const value = await t.run("buyer");
    expect(value.pricingSnapshot).toMatchObject({ source: "CONTRACT", unitPriceMinor: "1", totalPriceMinor: "3" });
    expect(t.db.supplierOffer.findFirst).toHaveBeenCalledWith(expect.objectContaining({ include: expect.objectContaining({
      contractPrices: expect.objectContaining({ where: expect.objectContaining({ buyerOrganizationId: "buyer" }) }),
    }) }));
  });
  it("rejects private buyer restrictions even if the caller knows the offer ID", async () => {
    const t = fixture(); t.offer.publication.allowedBuyerIds = ["buyer"];
    await expect(t.run("other")).rejects.toMatchObject({ status: 403 });
    await expect(t.run("buyer")).resolves.toBeTruthy();
  });
  it("rejects invalid UOM increments and reports stock without reserving it", async () => {
    const t = fixture(); await expect(t.run("buyer", 0.7)).rejects.toMatchObject({ status: 400 });
    t.offer.inventoryBalances[0].quantityAvailable = decimal("0");
    expect((await t.run()).pricingSnapshot.fulfillmentStatus).toBe("OUT_OF_STOCK");
  });
});
