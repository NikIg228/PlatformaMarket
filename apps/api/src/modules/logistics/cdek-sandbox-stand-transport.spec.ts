import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cdekSandboxStandEnabled, cdekSandboxStandRequest } from "./cdek-sandbox-stand-transport";

const request = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", request); request.mockReset();
  vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("LIMITED_TEST_STAND", "true");
  vi.stubEnv("CDEK_SANDBOX_STAND_ENABLED", "true"); vi.stubEnv("CDEK_SANDBOX_PROXY_KEY", "a".repeat(48));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it.each(["NODE_ENV", "LIMITED_TEST_STAND", "CDEK_SANDBOX_STAND_ENABLED", "CDEK_SANDBOX_PROXY_KEY"])("requires explicit isolated stand settings: %s", async key => {
  vi.stubEnv(key, ""); expect(cdekSandboxStandEnabled()).toBe(false);
  await expect(cdekSandboxStandRequest("https://api.edu.cdek.ru/v2/orders", {})).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
it.each(["https://api.cdek.ru/v2/orders", "http://api.edu.cdek.ru/v2/orders", "https://api.edu.cdek.ru:444/v2/orders", "https://secret@api.edu.cdek.ru/v2/orders", "https://api.edu.cdek.ru/other"])("rejects a destination outside sandbox: %s", async url => {
  await expect(cdekSandboxStandRequest(url, {})).rejects.toThrow("destination");
  expect(request).not.toHaveBeenCalled();
});
it("uses only the fixed proxy and preserves provider status without following redirects", async () => {
  request.mockResolvedValue(new Response('{"requests":[]}', { status: 400 }));
  const result = await cdekSandboxStandRequest("https://api.edu.cdek.ru/v2/orders?im_number=mkt-test", { headers: { Authorization: "Bearer synthetic" } });
  expect(result.status).toBe(400); expect(await result.text()).toBe('{"requests":[]}');
  expect(request).toHaveBeenCalledWith("http://cdek-sandbox-egress:4080/v2/orders?im_number=mkt-test", expect.objectContaining({redirect:"error", headers: {Authorization:"Bearer synthetic", "x-market-sandbox-key":"a".repeat(48)}}));
});
it("bounds response bodies", async () => {
  request.mockResolvedValue(new Response("x".repeat(1024 * 1024 + 1)));
  await expect(cdekSandboxStandRequest("https://api.edu.cdek.ru/v2/orders", {})).rejects.toThrow("too large");
});
