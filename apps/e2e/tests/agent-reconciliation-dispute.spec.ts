import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { agentReconciliationSchema } from "@marketplace/schemas";
import { passwordHash } from "../../api/src/modules/identity/password-codec";

const run = promisify(execFile);

test("R6.2: сервер хранит результат пробной ЭЦП сверки 8 + 2", async ({ page, browser, baseURL }, info) => {
  test.skip(process.env.AGENT_RECONCILIATION_SERVER_SIGNING_CHECK !== "true", "Requires the isolated test NCA trust profile");
  test.setTimeout(190_000);
  const target = new URL(process.env.DATABASE_URL!);
  expect(target.hostname).toMatch(/^(127\.0\.0\.1|localhost)$/);
  expect(target.pathname).toBe("/dentmarket_audit_20260914");
  const db = new PrismaClient();
  const second = await browser.newContext({ baseURL });
  const users = [randomUUID(), randomUUID()];
  const month = "2026-11";
  const path = `/api/auth/agent-program/reconciliation/${month}`;
  const savedAt = new Date("2026-12-01T09:00:00Z");
  const rows = [8, 2].map((quantity, index) => ({ id: randomUUID(), kind: "RECEIPT", occurredAt: `2026-11-${12 + index}T10:00:00.000Z`,
    supplierName: "Учебный поставщик", orderNumber: "TEST-RECONCILIATION", quantity: String(quantity),
    goodsAmountMinor: String(1000000 * quantity), currency: "KZT", receiptMonths: [] }));
  const password = `R6Test9-${randomUUID()}`;
  const status = "Пробная подпись проверена и сохранена";
  const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const actor = users[0]!;
  const readPath = `${path}?expectedAccountId=${actor}`;
  const pdfPath = `${path}/test-signing/pdf?expectedAccountId=${actor}`;
  const key = { agentUserId_month: { agentUserId: actor, month } };
  const login = async (request: APIRequestContext, id: string) => {
    const response = await request.post("/api/auth/login", { data: { email: `r62-test-proof-${id}@example.invalid`, password } });
    expect(response.status()).toBe(201);
    return { "x-csrf-token": (await response.json()).csrfToken };
  };
  try {
    for (const id of users) {
      await db.user.create({ data: { id, email: `r62-test-proof-${id}@example.invalid`, displayName: "Тестовый агент",
        passwordHash: passwordHash(password), emailVerifiedAt: new Date(), agentProfile: { create: { code: randomBytes(8).toString("hex").toUpperCase() } } } });
      await db.agentReconciliationDraft.create({ data: { agentUserId: id, month, savedAt, rows } });
    }
    const headers = await login(page.request, actor);
    const otherHeaders = await login(second.request, users[1]!);
    const initial = await db.agentReconciliationDraft.findUniqueOrThrow({ where: key });
    const originalResponse = await page.request.get(pdfPath);
    expect(originalResponse.status()).toBe(200);
    const original = await originalResponse.body();
    const preparePath = `${path}/test-signing/prepare`;
    const verifyPath = `${path}/test-signing/verify`;
    expect((await page.request.post(preparePath, { data: { expectedAccountId: actor } })).status()).toBe(401);
    expect((await second.request.get(pdfPath)).status()).toBe(401);
    const prepared = await page.request.post(preparePath, { data: { expectedAccountId: actor }, headers });
    expect(prepared.status()).toBe(201);
    const { pdfBase64, ...proof } = await prepared.json();
    expect(hash(Buffer.from(pdfBase64, "base64"))).toBe(hash(original));
    const invalid = await verifyTrialSignature(Buffer.concat([original, Buffer.from("\n")]), name => info.outputPath("altered", name), "valid");
    const crossAccount = await second.request.post(verifyPath, { data: { ...proof, expectedAccountId: users[1], cmsBase64: invalid }, headers: otherHeaders });
    expect(crossAccount.status()).toBe(409);
    expect((await page.request.post(verifyPath, { data: { ...proof, expectedAccountId: actor, cmsBase64: invalid }, headers })).status()).toBe(422);
    expect(await db.agentReconciliationTestSignature.count({ where: { agentUserId: { in: users } } })).toBe(0);

    let cmsBase64 = "";
    let observerError: unknown;
    await page.routeWebSocket("wss://127.0.0.1:13579/", socket => socket.onMessage(async message => {
      try {
        const payload = JSON.parse(String(message));
        expect(payload.args.signingParams.encapsulate).toBe(false);
        const bytes = Buffer.from(payload.args.data, "base64");
        expect(hash(bytes)).toBe(hash(original));
        cmsBase64 = await verifyTrialSignature(bytes, name => info.outputPath("exact", name), "valid");
        socket.send(JSON.stringify({ status: true, body: { result: [cmsBase64] } }));
      } catch (cause) { observerError = cause; socket.close({ code: 1011 }); }
    }));
    await page.goto("/personal/agent");
    const panel = page.getByRole("region", { name: "Месячная сверка" });
    async function openMonth() {
      await panel.getByLabel("Расчётный месяц").fill(month);
      await panel.getByRole("button", { name: "Показать сверку" }).click();
      await expect(panel.getByRole("listitem")).toHaveCount(2);
    }
    await openMonth();
    const submitted = page.waitForRequest(request => new URL(request.url()).pathname === verifyPath && request.method() === "POST");
    await panel.getByRole("button", { name: "Подписать и сохранить результат проверки" }).click();
    await expect(panel.getByText(status)).toBeVisible({ timeout: 95_000 });
    expect(observerError).toBeUndefined();
    const sent = (await submitted).postDataJSON();
    const replay = await Promise.all([1, 2].map(() => page.request.post(verifyPath, { headers, data: sent })));
    expect(replay.map(response => response.status())).toEqual([201, 201]);
    const receipt = await replay[0]!.json();
    expect(await replay[1]!.json()).toEqual(receipt);
    expect(receipt.originalSha256).toBe(hash(original));
    const evidence = await db.agentReconciliationTestSignature.findUniqueOrThrow({ where: key });
    expect(Buffer.from(evidence.original)).toEqual(original);
    expect(evidence.cmsSha256).toBe(hash(Buffer.from(cmsBase64, "base64")));
    expect(evidence.cmsEncrypted).not.toContain(cmsBase64);
    expect(await db.auditLog.count({ where: { actorId: actor, action: "agent.reconciliation.test_signature_verified" } })).toBe(1);
    expect(await db.agentReconciliationDraft.findUniqueOrThrow({ where: key })).toEqual(initial);
    const restored = await browser.newContext({ baseURL });
    try {
      const restoredHeaders = await login(restored.request, actor);
      const read = agentReconciliationSchema.parse(await (await restored.request.get(readPath)).json());
      expect(read).toMatchObject({ rows, rateStatus: "UNAPPROVED", testSignatureStatus: "VERIFIED", testSignatureReceipt: receipt });
      const expiredPreparation = await restored.request.post(verifyPath, { data: sent, headers: restoredHeaders });
      expect(expiredPreparation.status()).toBe(409);
      const refreshed = await restored.request.post(preparePath, { data: { expectedAccountId: actor }, headers: restoredHeaders });
      expect(refreshed.status()).toBe(201);
      const { pdfBase64: refreshedPdf, ...refreshedProof } = await refreshed.json();
      expect(Buffer.from(refreshedPdf, "base64")).toEqual(original);
      expect(refreshedProof.proof).not.toBe(sent.proof);
      const recovered = await restored.request.post(verifyPath, {
        data: { ...refreshedProof, expectedAccountId: actor, cmsBase64 }, headers: restoredHeaders,
      });
      expect(recovered.status()).toBe(201);
      expect(await recovered.json()).toEqual(receipt);
      expect(await db.agentReconciliationTestSignature.findUniqueOrThrow({ where: key })).toEqual(evidence);
      expect(await db.auditLog.count({ where: { actorId: actor, action: "agent.reconciliation.test_signature_verified" } })).toBe(1);
      expect(await db.agentReconciliationDraft.findUniqueOrThrow({ where: key })).toEqual(initial);
      const freshPage = await restored.newPage();
      await freshPage.goto("/personal/agent");
      await freshPage.getByLabel("Расчётный месяц").fill(month);
      await freshPage.getByRole("button", { name: "Показать сверку" }).click();
      await expect(freshPage.getByText(status)).toBeVisible();
    } finally { await restored.close(); }
  } finally {
    await second.close();
    await db.agentReconciliationTestSignature.deleteMany({ where: { agentUserId: { in: users } } });
    await db.agentReconciliationDraft.deleteMany({ where: { agentUserId: { in: users } } });
    await db.auditLog.deleteMany({ where: { actorId: { in: users } } });
    await db.supplierAgentProfile.deleteMany({ where: { userId: { in: users } } });
    await db.authSession.deleteMany({ where: { userId: { in: users } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  }
});

async function verifyTrialSignature(original: Buffer, file: (name: string) => string, state = "unstamped") {
  const { NCA_IDENTITY_JAVA_PATH: java, NCA_IDENTITY_CLASSPATH: classpath, NCA_AGENT_TEST_SDK: sdk } = process.env;
  if (!java || !classpath || !sdk) throw new Error("Configure the public NCA SDK test fixtures and compiled verifier");
  const readme = await readFile(resolve(sdk, "Keys and Certs/Gost2015/README.txt"), "utf8");
  const publicFixturePassword = /сертификатам:\s*(\S+)/.exec(readme)?.[1];
  if (!publicFixturePassword) throw new Error("Public SDK test password is unavailable");

  const originalPath = file("reconciliation-original.pdf");
  const modifiedPath = file("reconciliation-modified.pdf");
  const cmsPath = file("reconciliation-test.cms");
  const outputDir = dirname(originalPath);
  await mkdir(outputDir, { recursive: true });
  await Promise.all([
    writeFile(originalPath, original),
    writeFile(modifiedPath, Buffer.concat([original, Buffer.from("\n")])),
  ]);
  const args = ["-cp", classpath, "NcaIdentityFixtures", sdk, outputDir];
  const options = { windowsHide: true, timeout: 40_000 };
  await run(java, [...args, "sign", originalPath, cmsPath, state], {
    ...options, env: { ...process.env, NCA_TEST_KEY_PASSWORD: publicFixturePassword },
  });
  const intact = await run(java, [...args, "verify-detached", originalPath, cmsPath], options);
  expect(intact.stdout.trim()).toBe("VERIFIED");
  const modified = await run(java, [...args, "verify-detached", modifiedPath, cmsPath], options);
  expect(modified.stdout.trim()).toBe("INVALID_SIGNATURE");
  return (await readFile(cmsPath)).toString("base64");
}

test("R6.2: спор одной строки, перенос срока и отмена подписи сверки", async ({ page, browser, baseURL, request }, info) => {
  const verifyCms = process.env.AGENT_RECONCILIATION_CMS_TEST_MODE === "true";
  if (verifyCms) test.setTimeout(150_000);
  const db = new PrismaClient();
  const key = randomUUID().slice(0, 12);
  const password = `AgentTest9-${key}`;
  const month = "2026-10"; // 15 November 2026 was Sunday.
  const savedAt = new Date("2026-11-01T08:00:00Z");
  const root = `/api/auth/agent-program/reconciliation/${month}`;
  const reason = "В сверке указано неверное количество в первой приёмке";
  const rows = [8, 2].map((quantity, index) => ({
    id: randomUUID(), occurredAt: `2026-10-${12 + index}T10:00:00.000Z`, kind: "RECEIPT",
    supplierName: "Учебный поставщик", orderNumber: `DISPUTE-${key}`, quantity: String(quantity),
    goodsAmountMinor: String(quantity * 1_000_000), currency: "KZT", receiptMonths: [],
  }));
  const foreignRow = { ...rows[0]!, id: randomUUID(), orderNumber: `OTHER-${key}` };
  const accountIds: string[] = [];
  const other = await browser.newContext({ baseURL });
  const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const signingCalls: { hash: string; format: string; encapsulate: boolean }[] = [];
  let trialSignature: ((bytes: Buffer) => Promise<string>) | undefined;
  let signingError: unknown;
  await page.routeWebSocket("wss://127.0.0.1:13579/", socket => socket.onMessage(async message => {
    const command = JSON.parse(String(message));
    const bytes = Buffer.from(command.args.data, "base64");
    signingCalls.push({
      hash: hash(bytes), format: command.args.format,
      encapsulate: command.args.signingParams.encapsulate,
    });
    if (!trialSignature) {
      socket.send(JSON.stringify({ status: false, code: "USER_CANCELLED" }));
      return;
    }
    try {
      const cms = await trialSignature(bytes);
      socket.send(JSON.stringify({ status: true, body: { result: [cms] } }));
    } catch (error) {
      signingError = error;
      socket.close({ code: 1011 });
    }
  }));

  async function read(client: APIRequestContext, accountId: string) {
    const result = await client.get(`${root}?expectedAccountId=${accountId}`);
    expect(result.status(), await result.text()).toBe(200);
    return agentReconciliationSchema.parse(await result.json());
  }

  async function actor(name: string) {
    const user = await db.user.create({ data: {
      email: `agent-dispute-${name}-${key}@example.invalid`, displayName: `Агент ${name}`,
      passwordHash: passwordHash(password), emailVerifiedAt: new Date(),
      agentProfile: { create: { code: randomBytes(8).toString("hex").toUpperCase() } },
    } });
    accountIds.push(user.id);
    return user;
  }

  try {
    const [agent, stranger] = await Promise.all([actor("first"), actor("second")]);
    await db.agentReconciliationDraft.createMany({ data: [
      { agentUserId: agent.id, month, savedAt, rows },
      { agentUserId: stranger.id, month, savedAt, rows: [foreignRow] },
    ] });
    const strangerLogin = await other.request.post("/api/auth/login", { data: { email: stranger.email, password } });
    expect(strangerLogin.status()).toBe(201);
    const { csrfToken: strangerCsrf } = await strangerLogin.json();
    const path = (rowId: string) => `${root}/rows/${rowId}/disputes`;
    const submit = (client: APIRequestContext, accountId: string, csrf: string, rowId: string, description = reason) =>
      client.post(path(rowId), { headers: { "x-csrf-token": csrf }, data: { expectedAccountId: accountId, reason: description } });
    expect((await submit(request, agent.id, "", rows[0]!.id)).status()).toBe(401);
    expect((await submit(other.request, agent.id, strangerCsrf, rows[0]!.id)).status()).toBe(401);
    expect((await submit(other.request, stranger.id, strangerCsrf, rows[0]!.id)).status()).toBe(404);

    async function signIn() {
      await page.getByLabel("Рабочий email").fill(agent.email);
      await page.getByLabel(/^Пароль/).fill(password);
      await page.getByRole("button", { name: "Войти", exact: true }).click();
    }
    await page.goto("/login");
    await signIn();
    const section = page.getByRole("region", { name: "Месячная сверка" });
    async function showMonth() {
      await section.getByLabel("Расчётный месяц").fill(month);
      await section.getByRole("button", { name: "Показать сверку" }).click();
    }
    await showMonth();
    const subheading = section.getByText("Бесспорных строк: 2", { exact: true });
    await expect(subheading).toBeVisible();
    const initial = await read(page.request, agent.id);
    expect(initial.testDeadline).toEqual({ nominalDate: "2026-11-15", dueDate: "2026-11-13" });
    const firstRow = section.getByRole("listitem").filter({ hasText: "Количество: 8" });
    const secondRow = section.getByRole("listitem").filter({ hasText: "Количество: 2" });
    await firstRow.getByRole("button", { name: "Оспорить строку" }).click();
    await firstRow.getByLabel("Причина спора").fill(reason);

    const csrf = (await page.context().cookies()).find(cookie => cookie.name === "mp_csrf")!.value;
    expect((await submit(page.request, agent.id, csrf, rows[0]!.id, " ")).status()).toBe(400);
    expect((await submit(page.request, agent.id, csrf, foreignRow.id)).status()).toBe(404);
    const simultaneous = Promise.all([
      submit(page.request, agent.id, csrf, rows[0]!.id),
      submit(page.request, agent.id, csrf, rows[0]!.id),
    ]);
    await firstRow.getByRole("button", { name: "Открыть спор" }).click();
    await expect(firstRow.getByText("Спор открыт", { exact: true })).toBeVisible();
    await expect(firstRow.getByText(reason)).toBeVisible();
    await expect(secondRow.getByText("Спор открыт", { exact: true })).toHaveCount(0);
    await expect(secondRow.getByRole("button", { name: "Оспорить строку" })).toBeVisible();
    await expect(section.getByText("Бесспорных строк: 1", { exact: true })).toBeVisible();
    await expect(section.getByText(/Срок бесспорной части по тестовому календарю/).locator("time"))
      .toHaveAttribute("datetime", "2026-11-13");
    await expect(section.getByText("Ставка не утверждена", { exact: true })).toBeVisible();
    const after = await read(page.request, agent.id);
    expect(after).toMatchObject({ rows, savedAt: initial.savedAt, undisputedRowCount: 1, testDeadline: initial.testDeadline,
      disputes: [{ rowId: rows[0]!.id, status: "OPEN", reason }] });
    expect(after.disputes).toHaveLength(1);
    for (const repeat of await simultaneous) {
      expect(repeat.status(), await repeat.text()).toBe(201);
      expect(await repeat.json()).toEqual(after);
    }
    expect((await submit(page.request, agent.id, csrf, rows[0]!.id, "Другая причина")).status()).toBe(409);
    expect((await read(other.request, stranger.id)).disputes).toEqual([]);
    expect(await db.agentReconciliationDispute.count({ where: { agentUserId: agent.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { actorId: agent.id, action: "agent.reconciliation.dispute_opened" } })).toBe(1);
    const stored = await db.agentReconciliationDraft.findUniqueOrThrow({ where: { agentUserId_month: { agentUserId: agent.id, month } } });
    expect(stored.rows).toEqual(rows);
    expect(stored.savedAt).toEqual(savedAt);
    const originalPath = (accountId: string) => `${root}/test-signing/pdf?expectedAccountId=${accountId}`;
    const original = await page.request.get(originalPath(agent.id));
    expect(original.status()).toBe(200);
    expect(original.headers()["content-type"]).toContain("application/pdf");
    expect(original.headers()["cache-control"]).toContain("no-store");
    expect((await other.request.get(originalPath(agent.id))).status()).toBe(401);
    const missing = await page.request.get(originalPath(agent.id).replace("/2026-10/", "/2026-09/"));
    expect(missing.status()).toBe(404);
    const originalHash = hash(await original.body());
    const writes: string[] = [];
    page.on("request", outgoing => {
      if (outgoing.method() === "POST" && new URL(outgoing.url()).pathname.startsWith(root)) writes.push(outgoing.url());
    });
    const signingPanel = section.getByRole("region", { name: "Тестовая подпись сверки" });
    await expect(signingPanel.getByRole("status")).toHaveText("Ожидает подписи");
    await signingPanel.getByRole("button", { name: "Проверить подписание в NCALayer" }).click();
    await expect(signingPanel.getByRole("alert")).toHaveText("Подписание отменено");
    await expect(signingPanel.getByRole("status")).toHaveText("Ожидает подписи");
    expect(signingCalls).toEqual([{ hash: originalHash, format: "cms", encapsulate: false }]);
    expect(writes).toEqual([]);
    expect(await read(page.request, agent.id)).toEqual(after);

    const sessionBefore = await db.authSession.findFirstOrThrow({ where: { userId: agent.id, status: "ACTIVE" } });
    const logout = await page.request.post("/api/auth/logout", { headers: { "x-csrf-token": csrf } });
    expect(logout.status(), await logout.text()).toBe(201);
    expect((await page.request.get(originalPath(agent.id))).status()).toBe(401);
    expect((await db.authSession.findUniqueOrThrow({ where: { id: sessionBefore.id } })).status).toBe("REVOKED");
    await page.goto("/personal/agent");
    await page.getByRole("link", { name: "Войти в личный аккаунт" }).click();
    await signIn();
    await showMonth();
    const sessionAfter = await db.authSession.findFirstOrThrow({ where: { userId: agent.id, status: "ACTIVE" } });
    expect(sessionAfter.id).not.toBe(sessionBefore.id);
    await expect(signingPanel.getByRole("status")).toHaveText("Ожидает подписи");
    await expect(firstRow.getByText("Спор открыт", { exact: true })).toBeVisible();
    await expect(firstRow.getByText(reason)).toBeVisible();
    await expect(secondRow.getByText("Спор открыт", { exact: true })).toHaveCount(0);
    await expect(section.getByText("Бесспорных строк: 1", { exact: true })).toBeVisible();
    await expect(section.getByText(/Срок бесспорной части по тестовому календарю/).locator("time"))
      .toHaveAttribute("datetime", "2026-11-13");
    expect(await read(page.request, agent.id)).toEqual(after);
    const originalAfter = await page.request.get(originalPath(agent.id));
    expect(originalAfter.status()).toBe(200);
    expect(hash(await originalAfter.body())).toBe(originalHash);
    await page.screenshot({ path: info.outputPath("agent-reconciliation-unsigned.png"), fullPage: true });
    console.log(`R6.2 agent-dispute-${key}: immutable 8 + 2, cancellation and fresh login retain dispute on 8 and November 13 for 2`);

    if (verifyCms) {
      await test.step("Пробная ЭЦП принимает оригинал и отклоняет изменённый PDF", async () => {
        trialSignature = bytes => verifyTrialSignature(bytes, name => info.outputPath(name));
        await signingPanel.getByRole("button", { name: "Проверить подписание в NCALayer" }).click();
        const success = signingPanel.getByText("Пробная подпись получена в NCALayer", { exact: true });
        const failure = signingPanel.getByRole("alert");
        await expect(success.or(failure)).toBeVisible({ timeout: 95_000 });
        if (signingError) throw signingError;
        await expect(success).toBeVisible();
        expect(signingCalls).toEqual(Array(2).fill({ hash: originalHash, format: "cms", encapsulate: false }));
        expect(writes).toEqual([]);
        expect(await read(page.request, agent.id)).toEqual(after);
        const persisted = await db.agentReconciliationDraft.findUniqueOrThrow({ where: { agentUserId_month: { agentUserId: agent.id, month } } });
        expect(persisted).toEqual(stored);
        const downloaded = await page.request.get(originalPath(agent.id));
        expect(downloaded.status()).toBe(200);
        expect(hash(await downloaded.body())).toBe(originalHash);
        await page.screenshot({ path: info.outputPath("agent-reconciliation-trial-signature.png"), fullPage: true });
        console.log(`R6.2 agent-dispute-${key}: CMS verified for original PDF; INVALID_SIGNATURE for modified PDF; saved 8 + 2 and test deadline unchanged`);
      });
    }
  } finally {
    await other.close();
    await db.agentReconciliationDispute.deleteMany({ where: { agentUserId: { in: accountIds } } });
    await db.agentReconciliationDraft.deleteMany({ where: { agentUserId: { in: accountIds } } });
    await db.auditLog.deleteMany({ where: { actorId: { in: accountIds } } });
    await db.supplierAgentProfile.deleteMany({ where: { userId: { in: accountIds } } });
    await db.authSession.deleteMany({ where: { userId: { in: accountIds } } });
    await db.user.deleteMany({ where: { id: { in: accountIds } } });
    await db.$disconnect();
  }
});

test("R6.2: пробная ЭЦП сверки 8 + 2 через установленный NCALayer", async ({ page }, info) => {
  test.skip(process.env.AGENT_RECONCILIATION_LIVE_NCALAYER !== "true", "Requires the installed NCALayer and a public NCA SDK test certificate");
  test.setTimeout(200_000);
  const { NCA_IDENTITY_JAVA_PATH: java, NCA_IDENTITY_CLASSPATH: classpath, NCA_AGENT_TEST_SDK: sdk } = process.env;
  if (!java || !classpath || !sdk) throw new Error("Configure the NCA SDK verifier and public fixtures");
  const fixtureChain = await Promise.all(["CA_Test/NCA/nca_gost2022_test.cer", "CA_Test/ROOT/root_test_gost_2022.cer"]
    .map(async file => new X509Certificate(await readFile(resolve(sdk, "Keys and Certs", file))).toString()));
  await page.addInitScript(chain => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (this.url === "wss://127.0.0.1:13579/" && typeof data === "string") {
        const command = JSON.parse(data);
        if (command.module === "kz.gov.pki.knca.basics" && command.method === "sign") {
          // Like the SDK prototype, supply public test CAs only for this request.
          command.args.signerParams.chain = chain;
          send.call(this, JSON.stringify(command));
          return;
        }
      }
      send.call(this, data);
    };
  }, fixtureChain);
  const db = new PrismaClient();
  const id = randomUUID();
  const month = "2026-10";
  const email = `agent-live-nca-${id}@example.invalid`;
  const password = `AgentTest9-${id}`;
  const root = `/api/auth/agent-program/reconciliation/${month}`;
  const query = `?expectedAccountId=${id}`;
  const pdfUrl = `${root}/test-signing/pdf${query}`;
  const draftKey = { agentUserId_month: { agentUserId: id, month } };
  const rows = [8, 2].map((quantity, index) => ({
    id: randomUUID(), occurredAt: `2026-10-${12 + index}T10:00:00.000Z`, kind: "RECEIPT",
    supplierName: "Учебный поставщик", orderNumber: `NCALAYER-${id.slice(0, 8)}`, quantity: String(quantity),
    goodsAmountMinor: String(quantity * 1_000_000), currency: "KZT", receiptMonths: [],
  }));
  const exchanges: { original: Buffer; format: string; encapsulate: boolean }[] = [];
  const answers: Buffer[] = [];
  const observedErrors: string[] = [];
  const writes: string[] = [];
  page.on("websocket", socket => {
    if (socket.url() !== "wss://127.0.0.1:13579/") return;
    // Observe frames only. The browser connects directly to the installed NCALayer.
    socket.on("framesent", ({ payload }) => {
      const call = JSON.parse(String(payload));
      if (call.method !== "sign") return;
      exchanges.push({ original: Buffer.from(call.args.data, "base64"),
        format: call.args.format, encapsulate: call.args.signingParams.encapsulate });
    });
    socket.on("framereceived", ({ payload }) => {
      const response = JSON.parse(String(payload));
      const signature = response.body?.result?.[0];
      if (response.status === true && typeof signature === "string") {
        answers.push(Buffer.from(signature.replace(/-----BEGIN CMS-----|-----END CMS-----|\s/g, ""), "base64"));
      }
    });
    socket.on("socketerror", message => observedErrors.push(message));
  });
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname.startsWith(root)) writes.push(request.url());
  });

  try {
    await db.user.create({ data: {
      id, email, displayName: "Тестовый агент NCALayer", passwordHash: passwordHash(password), emailVerifiedAt: new Date(),
      agentProfile: { create: { code: randomBytes(8).toString("hex").toUpperCase() } },
    } });
    await db.agentReconciliationDraft.create({ data: { agentUserId: id, month, savedAt: new Date("2026-11-01T08:00:00Z"), rows } });
    expect((await page.request.post("/api/auth/login", { data: { email, password } })).status()).toBe(201);
    const snapshot = await db.agentReconciliationDraft.findUniqueOrThrow({ where: draftKey });
    async function readDraft() {
      const response = await page.request.get(root + query);
      expect(response.status()).toBe(200);
      return agentReconciliationSchema.parse(await response.json());
    }
    const before = await readDraft();
    expect(before).toMatchObject({ rows, rateStatus: "UNAPPROVED" });
    const original = await page.request.get(pdfUrl);
    expect(original.status()).toBe(200);
    const originalBytes = await original.body();

    await page.goto("/personal/agent");
    const reconciliation = page.getByRole("region", { name: "Месячная сверка" });
    await reconciliation.getByLabel("Расчётный месяц").fill(month);
    await reconciliation.getByRole("button", { name: "Показать сверку" }).click();
    await expect(reconciliation.getByRole("listitem")).toHaveCount(2);
    const panel = reconciliation.getByRole("region", { name: "Тестовая подпись сверки" });
    await panel.getByRole("button", { name: "Проверить подписание в NCALayer" }).click();
    console.log("Подписание в NCALayer запрошено. Выберите публичный тестовый сертификат из SDK НУЦ.");
    const success = panel.getByText("Пробная подпись получена в NCALayer", { exact: true });
    const failure = panel.getByRole("alert");
    await expect(success.or(failure)).toBeVisible({ timeout: 125_000 });
    if (await failure.isVisible()) throw new Error(`NCALayer: ${await failure.textContent()}; ${observedErrors.join(", ")}`);
    await expect(success).toBeVisible();

    expect(exchanges).toEqual([{ original: originalBytes, format: "cms", encapsulate: false }]);
    expect(answers).toHaveLength(1);
    const pdf = info.outputPath("reconciliation-original.pdf");
    const cms = info.outputPath("reconciliation-ncalayer.cms");
    await mkdir(dirname(pdf), { recursive: true });
    await Promise.all([writeFile(pdf, originalBytes), writeFile(cms, answers[0]!)]);
    const result = await run(java, ["-cp", classpath, "NcaIdentityFixtures", sdk, dirname(pdf), "verify-detached", pdf, cms],
      { windowsHide: true, timeout: 40_000 });
    expect(result.stdout.trim()).toBe("VERIFIED");
    expect(await readDraft()).toEqual(before);
    expect(await db.agentReconciliationDraft.findUniqueOrThrow({ where: draftKey })).toEqual(snapshot);
    const after = await page.request.get(pdfUrl);
    expect(after.status()).toBe(200);
    expect(await after.body()).toEqual(originalBytes);
    expect(writes).toEqual([]);
    await page.screenshot({ path: info.outputPath("agent-reconciliation-live-ncalayer.png"), fullPage: true });
    console.log(`R6.2 NCALAYER-${id.slice(0, 8)}: detached CMS VERIFIED on original; saved 8 + 2 unchanged`);
  } finally {
    await db.agentReconciliationDraft.deleteMany({ where: { agentUserId: id } });
    await db.auditLog.deleteMany({ where: { actorId: id } });
    await db.supplierAgentProfile.deleteMany({ where: { userId: id } });
    await db.authSession.deleteMany({ where: { userId: id } });
    await db.user.deleteMany({ where: { id } });
    await db.$disconnect();
  }
});
