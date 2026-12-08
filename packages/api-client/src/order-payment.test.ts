import { afterEach, expect, it, vi } from "vitest";
import { MarketplaceApiClient } from "./index";
afterEach(() => vi.unstubAllGlobals());
it("uses the order endpoint and preserves method/version/key without changing tenant", async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ paymentIntentId: "00000000-0000-4000-8000-000000000001", method: "PERSONAL_CARD", status: "PENDING", checkoutUrl: null }));
  vi.stubGlobal("fetch", fetcher);
  const api = new MarketplaceApiClient("/api", { getAccessToken: async () => "clinic-session" });
  const input = { method: "PERSONAL_CARD" as const, expectedVersion: 3, idempotencyKey: "payment-123" };
  await api.startOrderCardPayment("order", input);
  expect(fetcher).toHaveBeenCalledWith("/api/supplier-orders/order/card-payment", expect.objectContaining({ method: "POST", body: JSON.stringify(input), headers: expect.objectContaining({ authorization: "Bearer clinic-session" }) }));
});
