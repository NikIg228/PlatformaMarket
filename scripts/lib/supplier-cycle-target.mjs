export async function requireSupplierCycleApi(env = process.env, request = fetch) {
  const expected = env.SUPPLIER_CYCLE_RELEASE;
  const target = new URL(env.API_URL ?? "invalid:");
  if (!/^supplier-cycle-[a-f0-9-]{36}$/.test(expected ?? "") ||
    target.protocol !== "http:" || target.hostname !== "127.0.0.1" ||
    !target.port || target.pathname !== "/api" || target.search || target.hash ||
    target.username || target.password) {
    throw new Error("Run this supplier cycle through its npm verification command on an isolated test database.");
  }
  const health = await request(`${target}/health`, {
    redirect: "error", signal: AbortSignal.timeout(3_000),
  });
  const status = health.ok ? await health.json() : null;
  if (status?.service !== "marketplace-api" || status.environment !== "test" ||
    status.role !== "api" || status.release !== expected) {
    throw new Error("Supplier cycle API identity does not match the verification process.");
  }
  return target.href;
}
