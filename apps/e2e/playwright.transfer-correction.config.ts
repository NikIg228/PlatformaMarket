import { defineConfig } from "@playwright/test";
import { resolve } from "node:path";
import canonical from "./playwright.unified.config";

// Explicit opt-in. The API also verifies dataset, local storage, env and the exact test DB.
const [api, web] = Array.isArray(canonical.webServer) ? canonical.webServer : [];
if (!api || !web) throw new Error("Expected the unified API and frontend");
export default defineConfig({
  ...canonical,
  testMatch: "transfer-correction.e2e.ts",
  outputDir: resolve(__dirname, "../../.tmp/p12/results"),
  timeout: 180_000,
  use: { ...canonical.use, actionTimeout: 30_000 },
  webServer: [
    { ...api, env: { ...api.env, WAYBILL_TEST_SIGNING: "true", LOCAL_STORAGE_PATH: resolve(__dirname, "../../.tmp/p12/storage") } },
    web,
  ],
});
