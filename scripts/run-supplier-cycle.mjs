import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { resolve } from "node:path";
import { assertPortsAvailable, waitForSurface } from "./lib/local-readiness.mjs";
import { requireSupplierCycleApi } from "./lib/supplier-cycle-target.mjs";
import { testDatabaseUrl } from "./lib/test-database-profile.mjs";

const [mode, ...inputs] = process.argv.slice(2);
const expectedInputs = { csv: 1, pdf: 2, medstom: 0 };
if (!Object.hasOwn(expectedInputs, mode) || inputs.length !== expectedInputs[mode]) {
  throw new Error("Supply one CSV, two PDF paths (price list and catalogue), or use the Medstom fixture.");
}
const database = testDatabaseUrl();
const root = resolve(import.meta.dirname, "..");
const apiDirectory = resolve(root, "apps/api");
const port = Number(process.env.SUPPLIER_CYCLE_PORT ?? 4428);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid supplier cycle port.");
await assertPortsAvailable([port]);

const release = `supplier-cycle-${randomUUID()}`;
const hostEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  ["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG"].includes(key.toUpperCase())));
const env = {
  ...hostEnvironment,
  NODE_ENV: "test", DEPLOYMENT_PROFILE: "pilot", PROCESS_ROLE: "api", AUTH_MODE: "development",
  DATABASE_URL: database, API_HOST: "127.0.0.1", API_PORT: String(port), APP_RELEASE: release,
  API_URL: `http://127.0.0.1:${port}/api`, SUPPLIER_CYCLE_RELEASE: release,
  BACKGROUND_QUEUE_ENABLED: "false", LOG_LEVEL: "warn",
  SIGNATURE_CALLBACK_SECRET: randomUUID() + randomUUID(),
  PAYMENT_PROVIDER_MODE: "mock",
  OBJECT_STORAGE_DRIVER: "local", LOCAL_STORAGE_PATH: resolve(root, ".tmp", release),
  AV_SCAN_MODE: "disabled", AUTH_LOCAL_MAIL_ENABLED: "true", AUTH_EMAIL_BASE_URL: "http://127.0.0.1:3000",
};
const api = spawn(process.execPath, ["dist/src/main.js"], {
  cwd: apiDirectory, env, stdio: "inherit", windowsHide: true,
});
const stopped = once(api, "exit");
// Propagate a spawn failure without leaving readiness waiting or a promise unhandled.
void stopped.catch(() => {});
let cycle;
const stop = () => { cycle?.kill(); api.kill(); };
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, stop);
try {
  await Promise.race([
    waitForSurface(`${env.API_URL}/health/ready`, () => api.exitCode !== null, 45_000),
    stopped.then(() => { throw new Error("The isolated supplier cycle API stopped before readiness."); }),
  ]);
  await requireSupplierCycleApi(env);
  cycle = spawn(process.execPath, [`scripts/verify-${mode}-supplier-cycle.mjs`, ...inputs], {
    cwd: root, env, stdio: "inherit", windowsHide: true,
  });
  const [status] = await once(cycle, "exit");
  process.exitCode = status ?? 1;
} finally {
  if (api.exitCode === null && api.signalCode === null) api.kill();
  await stopped.catch(() => {});
  for (const signal of ["SIGINT", "SIGTERM"]) process.off(signal, stop);
}
