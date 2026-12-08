import { expect, it, vi } from "vitest";
import { cdekSandboxCities, cdekSandboxQuote, cdekSandboxPoints, cdekSandboxBook, cdekSandboxRefresh, cdekSandboxCancel } from "./cdek-sandbox";
import type { ClientTransport } from "../transport-contract";
it("encodes route and city and sends typed parcel input without credentials", async () => {
  const get = vi.fn(), post = vi.fn(); const transport = { get, post } as unknown as ClientTransport;
  await cdekSandboxCities(transport, "order/other", "Алматы & Астана");
  expect(get).toHaveBeenCalledWith(`/supplier-orders/order%2Fother/cdek-sandbox/cities?${new URLSearchParams({ city: "Алматы & Астана" })}`);
  const input = { fromCityCode: 1, toCityCode: 2, packages: [{ weight: 1000, length: 20, width: 20, height: 10 }] };
  await cdekSandboxQuote(transport, "order", input);
  expect(post).toHaveBeenCalledWith("/supplier-orders/order/cdek-sandbox/quotes", input);
});
it("scopes pickup and lifecycle requests to the order instead of accepting a provider ID",async()=>{
  const get=vi.fn(),post=vi.fn();const transport={get,post} as unknown as ClientTransport;
  await cdekSandboxPoints(transport,"order/other",4756,"send");expect(get).toHaveBeenCalledWith("/supplier-orders/order%2Fother/cdek-sandbox/points?cityCode=4756&purpose=send");
  const input={fromCityCode:4756,toCityCode:7669,packages:[{weight:1000,length:20,width:20,height:10}],tariffCode:136,expectedAmountMinor:"10000",shipmentPoint:"ALM1",deliveryPoint:"KAR1"};
  await cdekSandboxBook(transport,"order",input);await cdekSandboxRefresh(transport,"order");await cdekSandboxCancel(transport,"order");
  expect(post.mock.calls).toEqual([["/supplier-orders/order/cdek-sandbox/shipment",input],["/supplier-orders/order/cdek-sandbox/shipment/refresh",{}],["/supplier-orders/order/cdek-sandbox/shipment/cancel",{}]]);
});
