import type { CartItemResponse } from "@marketplace/schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCatalogDelivery, rememberCatalogDelivery } from "./catalog-delivery-preference";

const item: CartItemResponse = {
  id: "line-1", cartId: "cart-1", offerId: "offer-1", quantity: "1", totalPriceMinor: "250000", unitPriceMinor: "250000",
  currency: "KZT", priceSource: "OFFER", priceRuleId: null, pricingSnapshot: null,
  createdAt: "2026-12-02T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z",
};

describe("catalog delivery preference", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("restores method and estimate for the matching cart line", () => {
    sessionStorage.setItem("delivery-plan:buyer:cart-1", JSON.stringify({ method: "CDEK", address: "Saved address" }));
    rememberCatalogDelivery("buyer", item, { method: "SUPPLIER", amount: "10000", demo: false });
    expect(readCatalogDelivery("buyer", { id: item.cartId, items: [item] })).toMatchObject({ method: "SUPPLIER", amount: "10000" });
    expect(JSON.parse(sessionStorage.getItem("delivery-plan:buyer:cart-1")!)).toMatchObject({ method: "", address: "Saved address" });
    expect(readCatalogDelivery("other-buyer", { id: item.cartId, items: [item] })).toBeNull();
    expect(readCatalogDelivery("buyer", { id: "other-cart", items: [item] })).toBeNull();
  });

  it("retains the method but drops an estimate for a changed subtotal, quantity, or multi-item cart", () => {
    rememberCatalogDelivery("buyer", item, { method: "SUPPLIER", amount: "10000", demo: false });
    for (const items of [[{ ...item, totalPriceMinor: "300000" }], [{ ...item, quantity: "2" }], [item, { ...item, id: "line-2" }]]) {
      expect(readCatalogDelivery("buyer", { id: item.cartId, items })).toMatchObject({ method: "SUPPLIER", amount: null });
    }
    expect(readCatalogDelivery("buyer", { id: item.cartId, items: [] })).toBeNull();
  });
});
