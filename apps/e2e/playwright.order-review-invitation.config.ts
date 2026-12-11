import { defineConfig } from "@playwright/test";
import canonical from "./playwright.unified.config";

const servers = canonical.webServer;
if (!Array.isArray(servers) || process.env.DEPLOYMENT_PROFILE !== "go_live")
  throw new Error("Review invitation checks require the isolated canonical go_live API and web build");

export default defineConfig({
  ...canonical,
  testMatch: "order-review-invitation.spec.ts",
  webServer: servers.map((server, index) => index === 0
    ? { ...server, env: { ...server.env, DEPLOYMENT_PROFILE: "go_live" } } : server),
});
