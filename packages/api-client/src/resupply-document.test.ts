import { afterEach, expect, it, vi } from "vitest";
import { MarketplaceApiClient } from "./index";
afterEach(() => vi.unstubAllGlobals());
it("preserves claim/document scopes and all preparation versions", async () => {
  const fetcher = vi.fn(async () => new Response("{}", { status: 200 })); vi.stubGlobal("fetch", fetcher);
  const client = new MarketplaceApiClient("http://api.invalid/api", {});
  await client.getResupplyDocuments("order", "claim");
  const input = { kind: "SETTLEMENT" as const, expectedOrderVersion: 1, expectedShipmentVersion: 2, expectedExceptionVersion: 3, expectedResupplyVersion: 4, idempotencyKey: "draft-replay" };
  await client.prepareResupplyDocument("order", "claim", input);
  await client.downloadResupplyDocument("order", "claim", "document");
  expect(fetcher.mock.calls).toHaveLength(3);
  expect(fetcher).toHaveBeenNthCalledWith(2, "http://api.invalid/api/supplier-orders/order/discrepancies/claim/documents/prepare", expect.objectContaining({ method: "POST", body: JSON.stringify(input) }));
  expect(fetcher).toHaveBeenNthCalledWith(3, "http://api.invalid/api/supplier-orders/order/discrepancies/claim/documents/document/download", expect.anything());
});

it("downloads the claim archive as a ZIP with its attachment filename", async () => {
  const fetcher = vi.fn(async () => new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), { headers: {
    "content-type": "application/zip", "content-disposition": "attachment; filename*=UTF-8''resupply.zip",
  } }));
  vi.stubGlobal("fetch", fetcher);
  const client = new MarketplaceApiClient("http://api.invalid/api", {});
  const file = await client.downloadResupplyArchive("order", "claim");
  expect(fetcher).toHaveBeenCalledWith("http://api.invalid/api/supplier-orders/order/discrepancies/claim/documents/archive", expect.objectContaining({ cache: "no-store" }));
  expect(file.fileName).toBe("resupply.zip");
  expect(file.blob.type).toBe("application/zip");
});
