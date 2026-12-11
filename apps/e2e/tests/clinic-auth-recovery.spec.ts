import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile, unlink } from "node:fs/promises";
import { resolve } from "node:path";

test.use({ trace: "off", screenshot: "off" });

test("clinic email confirmation and password recovery use the current same-origin screens", async ({ page, browser, request, baseURL }) => {
  const db = new PrismaClient();
  const email = `clinic-recovery-${randomUUID()}@example.invalid`;
  const password = `Ab9!${randomBytes(12).toString("hex")}`;
  const nextPassword = `Cd8!${randomBytes(12).toString("hex")}`;
  const mailDirectory = resolve("../api/.tmp/auth-mail");
  const knownFiles = new Set(await readdir(mailDirectory).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return [] as string[];
  }));
  const ownMail = new Set<string>();
  const recoveryContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const recovery = await recoveryContext.newPage();
  page.setDefaultTimeout(10000);
  recovery.setDefaultTimeout(10000);
  const readLocalLink = async (pathname: string) => {
    for (const name of await readdir(mailDirectory)) {
      if (knownFiles.has(name) || !/^[a-f0-9-]{36}\.json$/.test(name)) continue;
      const path = resolve(mailDirectory, name);
      const contents = await readFile(path, "utf8").catch(error => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      if (!contents) continue;
      const mail = JSON.parse(contents) as { to: string; text: string; delivery: string; externalDelivery: boolean };
      if (mail.to !== email) continue;
      ownMail.add(path);
      expect(mail).toMatchObject({ delivery: "LOCAL_FILE", externalDelivery: false });
      const link = mail.text.split(/\s+/).find(word => word.startsWith(`${baseURL}${pathname}?`));
      if (link) return link;
    }
    throw new Error(`Expected a new synthetic message for ${pathname}`);
  };
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/register?returnTo=%2Fclinic");
    await page.getByLabel("ФИО владельца").fill("Тестовый владелец клиники");
    await page.getByLabel("Рабочий email").fill(email);
    await page.getByLabel("Название в кабинете").fill("Тестовая клиника");
    await page.getByPlaceholder("12 цифр без пробелов", { exact: true }).fill(`93${Date.now().toString().slice(-10)}`);
    const registrationPasswords = page.locator('input[autocomplete="new-password"]');
    await registrationPasswords.nth(0).fill(password);
    await registrationPasswords.nth(1).fill(password);
    await page.getByRole("button", { name: "Создать профиль", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Письмо сохранено локально", exact: true })).toBeVisible();
    const confirm = await readLocalLink("/verify-email");
    await page.goto(confirm);
    await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/clinic(?:\/|$)/);
    const account = await db.user.findUniqueOrThrow({ where: { email } });
    expect(account.emailVerifiedAt).not.toBeNull();
    expect(await db.userMfaFactor.count({ where: { userId: account.id } })).toBe(0);
    const oldSessions = await db.authSession.findMany({ where: { userId: account.id, status: "ACTIVE" }, select: { id: true } });
    expect(oldSessions.length).toBeGreaterThan(0);

    await recovery.goto("/login?signedOut=1&returnTo=%2Fclinic");
    await recovery.getByRole("link", { name: "Забыли пароль?", exact: true }).click();
    await expect(recovery).toHaveURL(url => url.pathname === "/forgot-password");
    const address = recovery.getByLabel("Рабочий email");
    await expect(address).toHaveValue("");
    const send = recovery.getByRole("button", { name: "Отправить письмо", exact: true });
    await address.fill(`missing-${email}`);
    await send.click();
    await expect(recovery.getByRole("region", { name: "Восстановить пароль" }).getByRole("alert")).toContainText("Аккаунт не найден");
    await address.fill(email);
    await send.focus();
    await recovery.keyboard.press("Enter");
    await expect(recovery.getByRole("status").filter({ hasText: "письмо доступно оператору" })).toBeVisible();
    const reset = await readLocalLink("/reset-password");
    await recovery.goto(reset);
    const resetPasswords = recovery.locator('input[autocomplete="new-password"]');
    await resetPasswords.nth(0).fill(nextPassword);
    await resetPasswords.nth(1).fill(nextPassword);
    await recovery.getByRole("button", { name: "Изменить пароль", exact: true }).click();
    await expect(recovery.getByRole("status").filter({ hasText: "Пароль изменён" })).toBeVisible();
    expect(await db.authSession.count({ where: { id: { in: oldSessions.map(session => session.id) }, status: "REVOKED" } })).toBe(oldSessions.length);
    const rejected = await request.post("/api/auth/login", { data: { email, password } });
    expect(rejected.status()).toBe(401);

    await recovery.goto(reset);
    await resetPasswords.nth(0).fill(password);
    await resetPasswords.nth(1).fill(password);
    await recovery.getByRole("button", { name: "Изменить пароль", exact: true }).click();
    await expect(recovery.getByRole("region", { name: "Новый пароль" }).getByRole("alert"))
      .toContainText("Ссылка восстановления недействительна или истекла");

    await recovery.goto("/login?signedOut=1&returnTo=%2Fclinic");
    await recovery.getByLabel("Рабочий email").fill(email);
    await recovery.locator('input[autocomplete="current-password"]').fill(nextPassword);
    await recovery.getByRole("button", { name: "Войти", exact: true }).click();
    await expect(recovery).toHaveURL(url => url.pathname === "/clinic" || url.pathname.startsWith("/clinic/"));
    expect(await db.authSession.count({ where: { userId: account.id, status: "ACTIVE" } })).toBeGreaterThan(0);
  } finally {
    if (!page.isClosed()) await page.goto("about:blank").catch(() => undefined);
    await recoveryContext.close();
    for (const path of ownMail) await unlink(path);
    const intents = await db.registrationIntent.findMany({ where: { email }, select: { id: true, organizationId: true } });
    const organizationIds = intents.flatMap(row => row.organizationId ? [row.organizationId] : []);
    const account = await db.user.findUnique({ where: { email }, select: { id: true } });
    await db.outboxEvent.deleteMany({ where: { aggregateId: { in: organizationIds } } });
    await db.platformOfferAcceptance.deleteMany({ where: { registrationIntentId: { in: intents.map(row => row.id) } } });
    await db.organizationSubscription.deleteMany({ where: { organizationId: { in: organizationIds } } });
    await db.registrationIntent.deleteMany({ where: { email } });
    if (account) {
      await db.authSession.deleteMany({ where: { userId: account.id } });
      await db.auditLog.deleteMany({ where: { actorId: account.id } });
      await db.securityEvent.deleteMany({ where: { actorId: account.id } });
    }
    await db.organization.deleteMany({ where: { id: { in: organizationIds } } });
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  }
});
