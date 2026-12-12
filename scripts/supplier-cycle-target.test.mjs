import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { promisify } from "node:util";
import test from "node:test";
import { requireSupplierCycleApi } from "./lib/supplier-cycle-target.mjs";

const release = "supplier-cycle-9c95b686-827c-4def-9859-da4cc8fc6602";
const target = { API_URL: "http://127.0.0.1:4428/api", SUPPLIER_CYCLE_RELEASE: release };
const health = { service: "marketplace-api", environment: "test", role: "api", release };
const run = promisify(execFile);

test("legacy supplier cycles refuse missing opt-in, remote origins and unsafe base paths before network I/O", async () => {
  const unexpectedRequest = () => assert.fail("Unverified target triggered a request");
  for (const env of [{}, { ...target, SUPPLIER_CYCLE_RELEASE: "" },
    ...["https://example.invalid/api", "http://127.0.0.1:4428/api?reset=true", "http://127.0.0.1:4428/api/pilot"]
      .map(API_URL => ({ ...target, API_URL }))]) {
    await assert.rejects(requireSupplierCycleApi(env, unexpectedRequest), /isolated test database/);
  }
});

test("all three direct legacy commands reject a caller-supplied API", async () => {
  for (const mode of ["csv", "pdf", "medstom"]) {
    await assert.rejects(run(process.execPath, [`scripts/verify-${mode}-supplier-cycle.mjs`],
      { env: { ...process.env, API_URL: target.API_URL, SUPPLIER_CYCLE_RELEASE: "" } }),
    /isolated test database/);
  }
});

test("the runner refuses to reuse a listening API port", async () => {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const env = { ...process.env, SUPPLIER_CYCLE_PORT: String(server.address().port) };
    await assert.rejects(run(process.execPath, ["scripts/run-supplier-cycle.mjs", "csv", "synthetic.csv"], { env }),
      /is occupied/);
    assert.equal(server.listening, true);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test("supplier cycle verifies the run identity by GET without following redirects", async () => {
  const seen = [];
  const request = body => async (url, options) => {
    seen.push({ url, options });
    return Response.json(body);
  };
  for (const invalid of [{ ...health, release: "local" }, { ...health, environment: "production" },
    { ...health, role: "worker" }, { ...health, service: "some-other-api" }]) {
    await assert.rejects(requireSupplierCycleApi(target, request(invalid)), /identity does not match/);
  }
  assert.equal(await requireSupplierCycleApi(target, request(health)), target.API_URL);
  assert.equal(seen.length, 5);
  for (const { url, options } of seen) {
    assert.equal(url, `${target.API_URL}/health`);
    assert.equal(options.redirect, "error");
    assert.equal(options.method ?? "GET", "GET");
  }
});
