import { describe, expect, it } from "vitest";
import { orderProposalDraftSchema, orderProposalSnapshotSchema, supplierDeliveryTrips } from "./order-proposals";

const id = "00000000-0000-4000-8000-000000000001";
const readyAt = "2026-12-04T10:00:00Z";
const schedule = { kind: "TWO", firstAmountMinor: "500000", secondAmountMinor: "500000", secondReadyAt: "2026-12-05T10:00:00Z", first: [{ lineId: id, quantity: "6" }] };
const base = {
  lines: [{ lineId: id, sourceItemId: id, offerId: id, warehouseId: id, quantity: "10", unitPriceMinor: "1000000", giftForLineId: null, priceTerms: "", readyAt }],
  terms: "Test",
  delivery: { method: "SUPPLIER", origin: "Warehouse", destination: "Clinic", service: "Local", additionalServices: [],
    parcels: [{ weightGrams: 100, lengthMm: 100, widthMm: 100, heightMm: 100 }], readyAt, amountMinor: "1000000", terms: "Final", validUntil: "2026-12-06T10:00:00Z", schedule },
};
const snapshot = (proposal: unknown, goods = "10000000", delivery = "1000000") => orderProposalSnapshotSchema.parse({ proposal,
  money: { currency: "KZT", goodsAmountMinor: goods, deliveryAmountMinor: delivery, deliveryRecipient: "SUPPLIER", totalAmountMinor: (BigInt(goods) + BigInt(delivery)).toString() },
  deliveryValidUntil: base.delivery.validUntil, deliveryGuaranteeReference: "supplier:test" });

describe("supplier delivery schedule", () => {
  it("quotes both covered trips with exact quantities and prices", () => {
    expect(supplierDeliveryTrips(snapshot(base))).toMatchObject([
      { number: 1, goodsAmountMinor: "6000000", deliveryAmountMinor: "500000", totalAmountMinor: "6500000", items: [{ quantity: "6" }] },
      { number: 2, goodsAmountMinor: "4000000", deliveryAmountMinor: "500000", totalAmountMinor: "4500000", items: [{ quantity: "4" }] },
    ]);
  });
  it("keeps one affordable delivery whole and preserves historic quotes", () => {
    const one = { ...base, delivery: { ...base.delivery, schedule: { kind: "ONE" }, amountMinor: "500000" } };
    expect(supplierDeliveryTrips(snapshot(one,"10000000","500000"))).toMatchObject([{ totalAmountMinor: "10500000", items: [{ quantity: "10" }] }]);
    expect(supplierDeliveryTrips(snapshot({ ...base, delivery: { ...base.delivery, schedule: undefined } }))).toEqual([]);
  });
  it.each([
    { secondAmountMinor: undefined }, { firstAmountMinor: "400000" }, { secondReadyAt: "2026-12-01T10:00:00Z" },
    { first: [{ lineId: id, quantity: "10" }] }, { first: [{ lineId: id, quantity: "11" }] },
    { first: [{ lineId: id, quantity: "6" }, { lineId: id, quantity: "1" }] },
  ])("rejects incomplete or inconsistent plans %o", patch => {
    expect(orderProposalDraftSchema.safeParse({ ...base, delivery: { ...base.delivery, schedule: { ...schedule, ...patch } } }).success).toBe(false);
  });
});
