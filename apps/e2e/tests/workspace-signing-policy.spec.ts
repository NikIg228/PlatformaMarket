import { expect, test } from "@playwright/test";
import { installPilotWorkspace } from "../fixtures/workspace-session";

const signingSocket = "wss://127.0.0.1:13579/";
const policySources = (header: string | null) => header?.split(";")
  .find(part => part.trimStart().startsWith("connect-src "))?.trim().split(/\s+/) ?? [];

for (const [capability, role] of [["BUYER", "clinic"], ["SUPPLIER", "supplier"]] as const) {
  test(`${role} profile opens only the designated signing socket`, async ({ page }) => {
    const session = await installPilotWorkspace(page, capability);
    let localConnections = 0;
    await page.routeWebSocket(signingSocket, socket => {
      localConnections++;
      socket.onMessage(() => socket.send("synthetic handshake"));
    });
    try {
      const home = await page.goto(`/${role}`);
      expect(policySources(await home!.headerValue("content-security-policy"))).toEqual(["connect-src", "'self'"]);
      await page.getByRole("button", { name: "Меню профиля", exact: true }).click();
      const response = page.waitForResponse(result => result.request().isNavigationRequest() && new URL(result.url()).pathname === `/${role}/profile`);
      await page.getByRole("menuitem", { name: "Мой профиль", exact: true }).click();
      const profile = await response;
      expect(policySources(await profile.headerValue("content-security-policy"))).toEqual(["connect-src", "'self'", "wss://127.0.0.1:13579"]);
      await expect(page.getByText("Подтвердите личность своей ЭЦП", { exact: false })).toBeVisible();
      const reply = await page.evaluate(url => new Promise<string>((resolve, reject) => {
        const socket = new WebSocket(url);
        socket.onopen = () => socket.send("probe");
        socket.onmessage = event => { socket.close(); resolve(String(event.data)); };
        socket.onerror = () => reject(new Error("Local signing socket was blocked"));
      }), signingSocket);
      expect(reply).toBe("synthetic handshake");
      const blocked = await page.evaluate(() => new Promise<string>(resolve => {
        document.addEventListener("securitypolicyviolation", event => resolve(event.violatedDirective), { once: true });
        new WebSocket("wss://other-signing-endpoint.invalid/").onerror = () => {};
      }));
      expect(blocked).toBe("connect-src");
      expect(localConnections).toBe(1);
    } finally {
      await session.dispose();
    }
  });
}
