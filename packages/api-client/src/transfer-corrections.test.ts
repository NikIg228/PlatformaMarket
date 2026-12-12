import { expect, it, vi } from "vitest";
import { MarketplaceApiClient } from "./index";
it("sends a versioned correction through the dedicated operation",async()=>{
  const client=new MarketplaceApiClient("http://api.invalid/api",{});
  const post=vi.spyOn(client,"post").mockResolvedValue({});
  const input={action:"REVIEW_CORRECTION" as const, correctionId:"case", reason:"Основание проверено", approve:true,
    idempotencyKey:"key", expectedVersion:3};
  await client.correctTransfer("a/b",input);
  expect(post).toHaveBeenCalledWith("/supplier-orders/a%2Fb/workflow/transfer-corrections",input);
});
