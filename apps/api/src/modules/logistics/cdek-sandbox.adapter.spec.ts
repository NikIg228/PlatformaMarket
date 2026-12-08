import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CdekSandboxAdapter } from "./cdek-sandbox.adapter";
import { OutboundRequestGateway } from "../../platform/security/outbound-request.gateway";

const response = (body: unknown, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
const token = () => response({ access_token: "test-token", expires_in: 3600 });
const input = { fromCityCode: 1, toCityCode: 2, packages: [{ weight: 1000, length: 20, width: 20, height: 10 }] };
const tariff = { tariff_code: 136, tariff_name: "Учебный тариф", delivery_mode: 4, delivery_sum: "123.45", period_min: 2, period_max: 4 };
describe("CDEK sandbox isolation and recovery", () => {
  const request = vi.fn();
  const adapter = () => new CdekSandboxAdapter({ request } as unknown as OutboundRequestGateway);
  beforeEach(() => {
    request.mockReset(); vi.stubEnv("NODE_ENV", "test"); vi.stubEnv("LIMITED_TEST_STAND", "false");
    vi.stubEnv("CDEK_SANDBOX_ENABLED", "true"); vi.stubEnv("CDEK_SANDBOX_CLIENT_ID", "test-id"); vi.stubEnv("CDEK_SANDBOX_CLIENT_SECRET", "test-secret");
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  it("uses the restricted transport only on an explicitly enabled limited production stand", async () => {
    vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("LIMITED_TEST_STAND", "true");
    vi.stubEnv("CDEK_SANDBOX_STAND_ENABLED", "true"); vi.stubEnv("CDEK_SANDBOX_PROXY_KEY", "k".repeat(48));
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({access_token:"test-token",expires_in:3600}))).mockResolvedValueOnce(new Response("[]"));
    vi.stubGlobal("fetch",fetchMock);
    expect(await adapter().cities("Алматы")).toEqual([]);
    expect(request).not.toHaveBeenCalled(); expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.stubEnv("LIMITED_TEST_STAND","false");
    expect(adapter().enabled()).toBe(false);
  });
  it.each(["production", "disabled", "limited", "missing-secret"])("fails closed in %s", async mode => {
    if (mode === "production") vi.stubEnv("NODE_ENV", "production");
    if (mode === "disabled") vi.stubEnv("CDEK_SANDBOX_ENABLED", "false");
    if (mode === "limited") vi.stubEnv("LIMITED_TEST_STAND", "true");
    if (mode === "missing-secret") vi.stubEnv("CDEK_SANDBOX_CLIENT_SECRET", "");
    await expect(adapter().quote(input)).rejects.toThrow(); expect(request).not.toHaveBeenCalled();
  });
  it("returns exact minor units and never a payable quote; reuses token", async () => {
    request.mockResolvedValueOnce(token()).mockResolvedValue(response({ tariff_codes: [tariff] }));
    const service = adapter();
    expect(await service.quote(input)).toMatchObject({ mode: "sandbox", payable: false, currency: "KZT", tariffs: [{ amountMinor: "12345" }] });
    await service.quote(input);
    expect(request).toHaveBeenCalledTimes(3);
    for (const [url, options] of request.mock.calls) {
      expect(url).toMatch(/^https:\/\/api\.edu\.cdek\.ru\/v2\//);
      expect(options.allowedHosts).toEqual(["api.edu.cdek.ru"]);
    }
    expect(JSON.parse(request.mock.calls[1][1].body)).toMatchObject({ currency: 2, packages: input.packages });
  });
  it("renews an expired token once", async () => {
    request.mockResolvedValueOnce(token()).mockResolvedValueOnce(response({}, 401)).mockResolvedValueOnce(token()).mockResolvedValueOnce(response([]));
    expect(await adapter().cities("Алматы")).toEqual([]); expect(request).toHaveBeenCalledTimes(4);
  });
  it("does not leak external errors or retry unknown failures", async () => {
    request.mockRejectedValue(new Error("secret provider response"));
    await expect(adapter().quote(input)).rejects.toThrow("Учебный сервис СДЭК недоступен");
    expect(request).toHaveBeenCalledTimes(1);
  });
  it.each(["-1", "1.001", "NaN", "1000000000000"])("rejects invalid money %s", async amount => {
    request.mockResolvedValueOnce(token()).mockResolvedValueOnce(response({ tariff_codes: [{ ...tariff, delivery_sum: amount }] }));
    await expect(adapter().quote(input)).rejects.toThrow();
  });
  it("coalesces concurrent authentication", async () => {
    request.mockResolvedValueOnce(token()).mockResolvedValue(response([]));
    const service = adapter(); await Promise.all([service.cities("Алматы"), service.cities("Астана")]);
    expect(request.mock.calls.filter(([url]) => url.endsWith("/oauth/token"))).toHaveLength(1);
  });
  it("filters pickup points by city, country and operation", async () => {
    const point = {code:"ALA1",name:"Point",location:{city_code:1,country_code:"KZ",address:"Test"},is_reception:true,is_handout:false};
    request.mockResolvedValueOnce(token()).mockResolvedValue(response([point,{...point,code:"OTHER",location:{...point.location,city_code:2}}]));
    const service=adapter(); expect(await service.points(1,"send")).toHaveLength(1); expect(await service.points(1,"receive")).toEqual([]);
  });
  it("creates only synthetic contents and never repeats a timed-out booking", async () => {
    request.mockResolvedValueOnce(token()).mockRejectedValueOnce(new Error("timeout"));
    await expect(adapter().createShipment("sandbox-id",{...input,tariffCode:136,shipmentPoint:"A",deliveryPoint:"B",expectedAmountMinor:"100"})).rejects.toThrow();
    expect(request.mock.calls.filter(([url])=>url.endsWith("/orders"))).toHaveLength(1);
    const body=JSON.parse(request.mock.calls[1][1].body); expect(body.recipient.name).toBe("Market sandbox recipient"); expect(body.packages[0].items[0].payment.value).toBe(0);
  });
  it("reads unknown results by the stable number and confirms cancellation only on provider evidence", async () => {
    const uuid="c7000000-0000-4000-8000-000000000001";
    request.mockResolvedValueOnce(token()).mockResolvedValueOnce(response({entity:{uuid,number:"sandbox-id"},requests:[{type:"CREATE",state:"ACCEPTED"}]})).mockResolvedValueOnce(response({entity:{uuid},requests:[{type:"DELETE",state:"ACCEPTED"}]})).mockResolvedValueOnce(response({entity:{uuid},requests:[{type:"DELETE",state:"SUCCESSFUL"}]}));
    const service=adapter(); expect(await service.shipment("sandbox-id",null)).toMatchObject({providerId:uuid,cancelled:false});
    expect(request.mock.calls[1][0]).toContain("im_number=sandbox-id");
    expect((await service.cancelShipment(uuid)).cancelled).toBe(false); expect((await service.shipment("sandbox-id",uuid,"123",true)).cancelled).toBe(true);
  });
  it("resolves an unconfirmed registration UUID by stable number without another POST", async () => {
    const uuid="c7000000-0000-4000-8000-000000000002";
    request.mockResolvedValueOnce(token()).mockResolvedValueOnce(response({entity:{uuid,number:"mkt-own",cdek_number:"123",statuses:[{code:"CREATED"}]}}));
    expect(await adapter().shipment("mkt-own","c7000000-0000-4000-8000-000000000001")).toMatchObject({providerId:uuid,number:"mkt-own",trackingNumber:"123"});
    expect(request.mock.calls[1][0]).toContain("im_number=mkt-own");
    expect(request.mock.calls[1][1].method).toBe("GET");
  });
  it("confirms disappearance only after cancellation and both exact identities are missing", async () => {
    const missing=response({requests:[{type:"GET",state:"INVALID",errors:[{code:"v2_entity_not_found"}]}]},400);
    request.mockResolvedValueOnce(token()).mockResolvedValue(missing);
    const service=adapter();
    expect((await service.shipment("own","c7000000-0000-4000-8000-000000000001","123",false)).cancelled).toBe(false);
    expect((await service.shipment("own","c7000000-0000-4000-8000-000000000001","123",true)).cancelled).toBe(true);
    expect(request.mock.calls.at(-1)?.[0]).toContain("cdek_number=123");
  });
  it.each([401,403,500])("does not interpret HTTP %s as cancellation", async status => {
    request.mockResolvedValueOnce(token()).mockResolvedValue(response({requests:[{type:"GET",state:"INVALID",errors:[{code:"v2_entity_not_found"}]}]},status));
    await expect(adapter().shipment("own","c7000000-0000-4000-8000-000000000001","123",true)).rejects.toThrow();
  });
  it("rejects ambiguous validation errors instead of claiming absence", async () => {
    request.mockResolvedValueOnce(token()).mockResolvedValueOnce(response({requests:[{type:"GET",state:"INVALID",errors:[{code:"400"}]}]},400));
    await expect(adapter().shipment("own",null)).rejects.toThrow();
  });
});
