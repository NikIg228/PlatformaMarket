import { defineConfig } from "@playwright/test";
import canonical from "./playwright.unified.config";

export default defineConfig({
  ...canonical,
  testMatch: ["operator-organizations-real.spec.ts", "operator-document-exceptions-real.spec.ts"],
  use: { ...canonical.use, trace: "off", screenshot: "off" },
  outputDir: "../../output/playwright/operator-organizations-real",
});
