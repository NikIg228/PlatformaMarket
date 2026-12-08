import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { agentAgreementViewSchema } from "@marketplace/schemas";
import { PDFDocument } from "pdf-lib";
import { passwordHash } from "../../api/src/modules/identity/password-codec";

const run = promisify(execFile);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const endpoint = "/api/auth/agent-program/agreement";

test("R6.2: актуальная редакция договора и серверная подпись агента", async ({ page, request, browser, baseURL }, info) => {
  test.setTimeout(210_000);
  const target = new URL(process.env.DATABASE_URL!);
  expect(target.hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(target.pathname).toBe("/dentmarket_audit_20260914");
  const { NCA_IDENTITY_JAVA_PATH: java, NCA_IDENTITY_CLASSPATH: classpath, NCA_IDENTITY_POLICY_PATH: policy, NCA_AGENT_TEST_SDK: sdk } = process.env;
  if (!java || !classpath || !policy || !sdk) throw new Error("Configure the local NCA SDK test verifier and fixtures");
  const fixtureFolder = resolve(policy, "..");
  const sdkReadme = await readFile(resolve(sdk, "Keys and Certs/Gost2015/README.txt"), "utf8");
  const publicFixturePassword = /сертификатам:\s*(\S+)/.exec(sdkReadme)?.[1];
  if (!publicFixturePassword) throw new Error("Public SDK test password is unavailable");
  const db = new PrismaClient();
  const users = [randomUUID(), randomUUID()];
  const email = (id: string) => `r62-${id}@example.invalid`;
  const password = `Agent9-${randomUUID()}`;
  const other = await browser.newContext({ baseURL });
  const versions: number[] = [];
  const csrfs = new Map<string, string>();
  let signedContainer: string | undefined;
  let signingObserverError: Error | undefined;
  let socketCalls = 0;
  let useCorruptedSignature = false;
  let cancelSigning = false;

  const publish = async (version: number, effectiveFrom: Date) => {
    const pdf = await PDFDocument.create();
    pdf.setTitle(`Synthetic agent agreement ${version}`);
    pdf.addPage().drawText(`Test agreement revision ${version}`);
    const bytes = Buffer.from(await pdf.save());
    await db.agentAgreementVersion.create({ data: { version, title: `Тестовый договор ${version}`, effectiveFrom, pdf: bytes, pdfSha256: hash(bytes) } });
    versions.push(version);
    return bytes;
  };

  try {
    for (const id of users) {
      await db.user.create({ data: { id, email: email(id), displayName: "Тестовый агент", passwordHash: passwordHash(password), emailVerifiedAt: new Date() } });
      await db.supplierAgentProfile.create({ data: { userId: id, code: randomBytes(8).toString("hex").toUpperCase() } });
      const api = id === users[0] ? page.request : other.request;
      const login = await api.post("/api/auth/login", { data: { email: email(id), password } });
      expect(login.status()).toBe(201);
      const { csrfToken } = await login.json();
      csrfs.set(id, csrfToken);
    }
    const base = ((await db.agentAgreementVersion.aggregate({ _max: { version: true } }))._max.version ?? 0) + 1;
    const edition = await publish(base, new Date(Date.now() - 1000));
    await publish(base + 2, new Date(Date.now() + 86_400_000));
    expect((await request.get(endpoint)).status()).toBe(401);
    const headers = { "x-csrf-token": csrfs.get(users[0]!)! };
    const data = { expectedAccountId: users[0], version: base };
    expect((await page.request.post(`${endpoint}/prepare`, { data })).status()).toBe(401);
    expect((await page.request.post(`${endpoint}/prepare`, { data: { ...data, expectedAccountId: users[1] }, headers })).status()).toBe(401);

    await page.routeWebSocket("wss://127.0.0.1:13579/", socket => socket.onMessage(async message => {
      try {
        const command = JSON.parse(String(message));
        const bytes = Buffer.from(command.args.data, "base64");
        expect(command.args.signingParams.encapsulate).toBe(false);
        socketCalls++;
        if (cancelSigning) {
          socket.send(JSON.stringify({ status: false, code: "USER_CANCELLED" }));
          return;
        }
        const original = info.outputPath(`original-${socketCalls}.pdf`);
        const cms = info.outputPath(`cms-${socketCalls}.bin`);
        await mkdir(resolve(original, ".."), { recursive: true });
        if (useCorruptedSignature) bytes[bytes.length - 2] ^= 1;
        await writeFile(original, bytes);
        await run(java, ["-cp", classpath, "NcaIdentityFixtures", sdk, fixtureFolder, "sign", original, cms, "valid"], {
          env: { ...process.env, NCA_TEST_KEY_PASSWORD: publicFixturePassword }, windowsHide: true, timeout: 40_000,
        });
        signedContainer = (await readFile(cms)).toString("base64");
        socket.send(JSON.stringify({ status: true, body: { result: [signedContainer] } }));
      } catch (cause) {
        signingObserverError = cause instanceof Error ? cause : new Error("SDK fixture failed");
        socket.close({ code: 1011 });
      }
    }));

    await page.goto("/personal/agent");
    const panel = page.getByRole("region", { name: "Агентский договор" });
    await expect(panel.getByText(new RegExp(`Редакция ${base} от`))).toBeVisible();
    await expect(panel.getByRole("status")).toHaveText("Ожидает подписи");
    const editionLink = await panel.getByRole("link", { name: "Открыть действующую редакцию (PDF)" }).getAttribute("href");
    const editionResponse = await page.request.get(editionLink!);
    expect(editionResponse.headers()["content-type"]).toContain("application/pdf");
    expect(hash(await editionResponse.body())).toBe(hash(edition));
    const prepare = panel.getByRole("button", { name: "Подготовить к подписанию" });
    await prepare.focus();
    await page.keyboard.press("Enter");
    const originalLink = await panel.getByRole("link", { name: "Открыть оригинал для подписи (PDF)" }).getAttribute("href");
    const original = await page.request.get(originalLink!);
    expect(original.status()).toBe(200);
    const originalHash = hash(await original.body());
    expect((await other.request.get(originalLink!)).status()).toBe(404);
    const draft = agentAgreementViewSchema.parse(await (await page.request.get(endpoint)).json());
    if (draft.status !== "AWAITING_SIGNATURE" || !draft.preparation) throw new Error("The agreement was not prepared");
    expect(draft.preparation.checksumSha256).toBe(originalHash);
    const sign = panel.getByRole("button", { name: "Подписать через NCALayer" });
    cancelSigning = true;
    await sign.click();
    await expect(panel.getByRole("alert")).toHaveText("Подписание отменено");
    await expect(panel.getByRole("status")).toHaveText("Ожидает подписи");
    cancelSigning = false;
    useCorruptedSignature = true;
    const invalid = page.waitForResponse(response => response.url().endsWith(`${endpoint}/sign`));
    await sign.click();
    expect((await invalid).status()).toBe(422);
    await expect(panel.getByRole("status")).toHaveText("Ожидает подписи");
    expect(await db.agentAgreementAcceptance.count({ where: { version: base, signedAt: { not: null } } })).toBe(0);

    useCorruptedSignature = false;
    await sign.click();
    await expect(panel.getByRole("status")).toHaveText(/^Подписано /, { timeout: 55_000 });
    expect(signingObserverError).toBeUndefined();
    expect(socketCalls).toBe(3);
    const sent = { ...data, preparationId: draft.preparation.id, cmsBase64: signedContainer! };
    const replays = await Promise.all([1, 2].map(() => page.request.post(`${endpoint}/sign`, { data: sent, headers })));
    expect(replays.map(response => response.status())).toEqual([201, 201]);
    const saved = await db.agentAgreementAcceptance.findUniqueOrThrow({ where: { id: draft.preparation.id } });
    expect(saved.originalSha256).toBe(originalHash);
    expect(saved.cmsSha256).toBe(hash(Buffer.from(signedContainer!, "base64")));
    expect(saved.cmsEncrypted).not.toContain(signedContainer!);
    expect(await db.auditLog.count({ where: { actorId: users[0], action: "agent.agreement.signed" } })).toBe(1);
    await expect(db.agentAgreementAcceptance.update({ where: { id: saved.id }, data: { signedAt: new Date() } })).rejects.toThrow(/immutable/);
    await expect(db.agentAgreementVersion.update({ where: { version: base }, data: { title: "changed" } })).rejects.toThrow(/immutable/);
    await page.reload();
    await expect(panel.getByRole("status")).toHaveText(/^Подписано /);
    await page.screenshot({ path: info.outputPath("agreement-signed.png") });

    await publish(base + 1, new Date(Date.now() - 1000));
    expect((await page.request.post(`${endpoint}/sign`, { data: sent, headers })).status()).toBe(409);
    expect(hash(await (await page.request.get(originalLink!)).body())).toBe(originalHash);
    await page.setViewportSize({ width: 390, height: 850 });
    await page.reload();
    await expect(panel.getByText(new RegExp(`Редакция ${base + 1} от`))).toBeVisible();
    await expect(panel.getByRole("status")).toHaveText("Ожидает подписи");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("agreement-new-edition.png") });
    await prepare.click();
    await sign.click();
    await expect(panel.getByRole("status")).toHaveText(/^Подписано /, { timeout: 55_000 });
    expect(await db.agentAgreementAcceptance.count({ where: { agentUserId: users[0], signedAt: { not: null } } })).toBe(2);
    expect(await db.agentAgreementAcceptance.count({ where: { agentUserId: users[1], signedAt: { not: null } } })).toBe(0);
    console.log("R6.2 PASS: browser, real SDK CMS, exact original, tamper denial, guarded replay, edition renewal and durable status");
  } finally {
    await other.close();
    await db.agentAgreementAcceptance.deleteMany({ where: { agentUserId: { in: users } } });
    await db.agentAgreementVersion.deleteMany({ where: { version: { in: versions } } });
    await db.supplierAgentProfile.deleteMany({ where: { userId: { in: users } } });
    await db.authSession.deleteMany({ where: { userId: { in: users } } });
    await db.auditLog.deleteMany({ where: { actorId: { in: users } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  }
});
