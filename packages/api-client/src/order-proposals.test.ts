import { afterEach, expect, it, vi } from "vitest";
import { MarketplaceApiClient } from "./index";

afterEach(() => vi.unstubAllGlobals());
it("sends a complete version-bound acceptance and retains its replay key", async () => {
  const fetcher = vi.fn().mockImplementation(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetcher);
  const client = new MarketplaceApiClient("http://api.invalid/api", {});
  await client.getOrderProposals("order-1");
  expect(fetcher.mock.calls[0][0]).toBe("http://api.invalid/api/supplier-orders/order-1/proposals");
  const input = { action: "ACCEPT" as const, expectedVersion: 3, proposalId: "proposal-1", idempotencyKey: "unchanged-retry-key" };
  await client.executeOrderProposal("order-1", input);
  expect(fetcher.mock.calls[1][1]).toMatchObject({ method: "POST", body: JSON.stringify(input) });
});
it("retains a stale-version conflict for the caller to refresh without discarding input", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: "Заказ изменился" }), { status: 409 })));
  const client = new MarketplaceApiClient("http://api.invalid/api", {});
  await expect(client.executeOrderProposal("order-1", { action: "REQUEST_CHANGE", expectedVersion: 3, idempotencyKey: "retry", comment: "Изменить количество" })).rejects.toMatchObject({ status: 409 });
});
