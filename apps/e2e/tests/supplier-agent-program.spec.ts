import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { readFile, readdir, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type APIRequestContext, type BrowserContext } from "@playwright/test";
import { agentAccountProgramSchema, type AgentAccountProgram } from "@marketplace/schemas";
import { passwordHash } from "../../api/src/modules/identity/password-codec";
import { generateTotp } from "../../api/src/platform/security/totp";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("П36: личный аккаунт агента, регистрация поставщика и первая приёмка", async ({ page, browser, request, baseURL }, info) => {
  test.setTimeout(220_000);
  const fixture = await offerPromotionFixture();
  const { db, buyer, supplier: existing, main } = fixture;
  const prefix = `p36-${fixture.key.slice(0, 12)}`;
  const email = (tag: string) => `${prefix}-${tag}@example.invalid`;
  const password = `TestAgent9-${prefix}`;
  const publicRoot = "/api/onboarding/registrations";
  const programPath = "/api/auth/agent-program";
  const windowMs = 90 * 86_400_000;
  const spool = resolve(__dirname, "../../api/.tmp/auth-mail");
  const ownMail = new Set<string>();
  const newContexts: BrowserContext[] = [];
  const createdCarts: string[] = [];

  async function context() {
    const value = await browser.newContext({ baseURL });
    newContexts.push(value);
    return value;
  }

  async function post(client: APIRequestContext, path: string, data: unknown, status = 201, headers?: Record<string, string>) {
    const response = await client.post(path, { data, headers });
    expect(response.status(), `${path}, expected ${status}`).toBe(status);
    return response.json();
  }

  function active(response: AgentAccountProgram) {
    expect(response.program.status).toBe("ACTIVE");
    if (response.program.status !== "ACTIVE") throw new Error("Agent is inactive");
    return response.program;
  }

  async function readProgram(client: APIRequestContext) {
    const response = await client.get(programPath);
    expect(response.status()).toBe(200);
    return agentAccountProgramSchema.parse(await response.json());
  }

  function invite(tag: string, code?: string, bin = String(randomInt(100000000000, 999999999999))) {
    return { email: email(tag), bin, ownerDisplayName: `Владелец ${tag}`, legalName: "", organizationDisplayName: `Поставщик ${tag} ${prefix}`,
      capability: "SUPPLIER", termsAccepted: true, privacyAccepted: true, idempotencyKey: randomUUID(),
      ...(code ? { agentCode: code, agentCodeSource: "MANUAL" } : {}),
    };
  }

  async function registerInBrowser(href: string, tag: string, prefilled: string, changedCode?: string) {
    const supplierContext = await context();
    const form = await supplierContext.newPage();
    const before = new Set(await readdir(spool).catch(() => [] as string[]));
    const registration = invite(tag);
    await form.goto(href);
    const field = form.getByLabel("Код агента (необязательно)");
    await expect(field).toHaveValue(prefilled);
    if (changedCode !== undefined) {
      await field.clear();
      await expect(field).toHaveValue("");
      if (changedCode) await field.fill(changedCode.toLowerCase());
    }
    await form.getByLabel("ФИО владельца").fill(registration.ownerDisplayName);
    await form.getByLabel("Рабочий email").fill(registration.email);
    await form.getByLabel("Название в кабинете").fill(registration.organizationDisplayName);
    await form.getByLabel("БИН или ИИН").fill(registration.bin);
    await form.getByLabel(/^Пароль/).fill(password);
    await form.getByLabel("Подтвердите пароль").fill(password);
    await form.getByRole("button", { name: "Создать профиль", exact: true }).click();
    await expect(form.getByRole("heading", { name: "Письмо сохранено локально" })).toBeVisible();
    const draft = await db.registrationIntent.findFirstOrThrow({ where: { email: registration.email } });
    expect(draft.status).toBe("PENDING");
    expect(draft.agentCode).toBe(changedCode === "" ? null : changedCode ?? prefilled);
    expect(draft.agentCodeSource).toBe(changedCode === "" ? null : changedCode ? "MANUAL" : "LINK");
    expect(await db.supplierAgentAttribution.count({ where: { registrationId: draft.id } })).toBe(0);

    let token: string | undefined;
    await expect.poll(async () => {
      for (const name of await readdir(spool)) {
        if (before.has(name) || !/^[0-9a-f-]{36}\.json$/i.test(name)) continue;
        const file = resolve(spool, name);
        const mail = JSON.parse(await readFile(file, "utf8"));
        if (mail.to !== registration.email) continue;
        ownMail.add(file);
        const link = mail.text.split(/\r?\n/).find((line: string) => line.startsWith(`${baseURL}/verify-email?`));
        if (link) token = new URL(link).searchParams.get("token") ?? undefined;
      }
      return Boolean(token);
    }).toBe(true);
    const verified = await post(supplierContext.request, "/api/auth/email/verify", { token });
    expect(verified.capability).toBe("SUPPLIER");
    return { ...registration, id: verified.organizationId as string, userId: verified.user.id as string, accessToken: verified.accessToken as string };
  }

  try {
    const [agentA, agentB] = await Promise.all(["a", "b"].map(tag => db.user.create({ data: {
      email: email(tag), displayName: `Агент ${tag.toUpperCase()}`, passwordHash: passwordHash(password), emailVerifiedAt: new Date(),
    } })));
    const strangers = await request.get(programPath, { headers: { "x-user-id": agentA.id } });
    expect(strangers.status()).toBe(401);
    await page.goto("/personal/agent");
    await expect(page.getByRole("link", { name: "Войти в личный аккаунт" })).toHaveAttribute("href", /returnTo=/);
    await page.goto("/login");
    await page.getByLabel("Рабочий email").fill(agentA.email);
    await page.getByLabel(/^Пароль/).fill(password);
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Агентская программа" })).toBeVisible();
    await page.getByRole("button", { name: "Подключиться к программе" }).click();
    await expect(page.getByRole("heading", { name: "Приглашение поставщика" })).toBeVisible();
    const first = active(await readProgram(page.request));
    const link = await page.getByRole("link", { name: /register\?role=supplier/ }).getAttribute("href");
    expect(new URL(link!).searchParams.get("agent")).toBe(first.code);

    const other = await context();
    const secondSession = await post(other.request, "/api/auth/login", { email: agentB.email, password });
    const personalBearer = { authorization: `Bearer ${secondSession.accessToken}` };
    const enrollment = await post(other.request, "/api/identity/mfa/totp/enroll", {}, 201, personalBearer);
    const elevated = await post(other.request, "/api/identity/mfa/totp/verify", { code: generateTotp(enrollment.secret) }, 201, personalBearer);
    expect(elevated.activeOrganizationId).toBeNull();
    expect((await other.request.get("/api/auth/workspaces", { headers: { authorization: `Bearer ${elevated.accessToken}` } })).status()).toBe(401);
    await post(other.request, programPath, { expectedAccountId: agentB.id }, 401);
    await post(other.request, programPath, { expectedAccountId: agentA.id }, 401, { "x-csrf-token": secondSession.csrfToken });
    const enable = () => post(other.request, programPath, { expectedAccountId: agentB.id }, 201, { "x-csrf-token": secondSession.csrfToken });
    const [second, secondReplay] = (await Promise.all([enable(), enable()])).map(value => active(agentAccountProgramSchema.parse(value)));
    expect(secondReplay).toEqual(second);
    expect(second.code).not.toBe(first.code);

    const one = await registerInBrowser(link!, "link", first.code);
    const alternate = new URL(link!);
    alternate.searchParams.set("agent", second.code);
    const two = await registerInBrowser(alternate.href, "manually-edited", second.code, first.code);
    const noReferral = await registerInBrowser(link!, "cleared", first.code, "");
    expect(await db.supplierAgentAttribution.findUnique({ where: { supplierOrganizationId: noReferral.id } })).toBeNull();
    const sourceRows = await db.supplierAgentAttribution.findMany({ where: { supplierOrganizationId: { in: [one.id, two.id] } } });
    expect(sourceRows).toHaveLength(2);
    expect(sourceRows.find(row => row.supplierOrganizationId === one.id)).toMatchObject({ agentUserId: agentA.id, source: "LINK" });
    expect(sourceRows.find(row => row.supplierOrganizationId === two.id)).toMatchObject({ agentUserId: agentA.id, source: "MANUAL" });
    expect(active(await readProgram(other.request)).suppliers).toEqual([]);
    const preexisting = await db.organization.findUniqueOrThrow({ where: { id: existing.organizationId } });
    const used = await post(request, publicRoot, invite("existing", first.code, preexisting.bin), 409);
    expect(JSON.stringify(used)).not.toContain(preexisting.id);
    expect(JSON.stringify(used)).not.toContain(preexisting.displayName);

    const contender = invite("race-a", first.code);
    const original = await post(request, publicRoot, contender);
    await post(request, publicRoot, { ...contender, agentCode: second.code }, 409);
    // A competing pending intent represents the race between preflight and insert.
    // Both claims below still go through the normal transactional onboarding service.
    const otherToken = randomBytes(48).toString("base64url");
    await db.registrationIntent.create({ data: {
      email: email("race-b"), bin: contender.bin, ownerDisplayName: "Тестовый владелец Б", legalName: "", organizationDisplayName: `Поставщик Б ${prefix}`,
      capability: "SUPPLIER", agentCode: second.code, agentCodeSource: "MANUAL",
      idempotencyKey: randomUUID(), tokenHash: createHash("sha256").update(otherToken).digest("hex"),
      consentVersion: "2026-07-17", termsAcceptedAt: new Date(), privacyAcceptedAt: new Date(), expiresAt: new Date(Date.now() + 60_000),
    } });
    const complete = (registrationToken: string) => request.post(`${publicRoot}/complete-development`, { data: { registrationToken } });
    const tokens = [original.registrationToken, otherToken] as const;
    const results = await Promise.all(tokens.map(complete));
    expect(results.map(value => value.status()).sort()).toEqual([201, 409]);
    const winner = results.findIndex(value => value.status() === 201);
    const won = await results[winner]!.json();
    await post(request, `${publicRoot}/complete-development`, { registrationToken: tokens[winner] });
    expect(await db.supplierAgentAttribution.findUnique({ where: { supplierOrganizationId: won.organizationId } }))
      .toMatchObject({ agentUserId: winner === 0 ? agentA.id : agentB.id });
    const self = await post(request, publicRoot, { ...invite("self", first.code), email: agentA.email });
    const selfResult = await post(request, `${publicRoot}/complete-development`, { registrationToken: self.registrationToken });
    expect(await db.supplierAgentAttribution.findUnique({ where: { supplierOrganizationId: selfResult.organizationId } })).toBeNull();

    const existingOffer = await db.supplierOffer.findUniqueOrThrow({ where: { id: main.id } });
    async function receiptFixture(vendorId: string, tag: string) {
      const warehouse = await db.warehouse.create({ data: { supplierOrganizationId: vendorId, code: `${prefix}-${tag}`, name: "Тестовый склад", addressLine: "Учебный адрес, 1" } });
      const offer = await db.supplierOffer.create({ data: { supplierOrganizationId: vendorId, productVariantId: existingOffer.productVariantId,
        supplierSku: `${prefix}-${tag}`, saleUnitId: existingOffer.saleUnitId, status: "ACTIVE", sourceType: "MANUAL" } });
      const cart = await db.cart.create({ data: { buyerOrganizationId: buyer.organizationId, status: "CHECKED_OUT" } });
      createdCarts.push(cart.id);
      const basket = await db.cartItem.create({ data: { cartId: cart.id, offerId: offer.id, quantity: 2, unitPriceMinor: 123000,
        totalPriceMinor: 246000, currency: "KZT", priceSource: "MANUAL", pricingSnapshot: {} } });
      const order = await db.supplierOrder.create({ data: { orderNumber: `P36-${tag}-${fixture.key}`, status: "SHIPPED", paymentStatus: "PAID",
        supplier: { connect: { id: vendorId } }, buyer: { connect: { id: buyer.organizationId } }, subtotalAmountMinor: 246000, currency: "KZT", commerceDataset: "TEST",
        checkout: { create: { cartId: cart.id, buyerOrganizationId: buyer.organizationId, totalAmountMinor: 246000, currency: "KZT", status: "COMPLETED", idempotencyKey: randomUUID(), pricingSnapshot: {} } },
        items: { create: { cartItemId: basket.id, offerId: offer.id, productVariantId: offer.productVariantId, warehouseId: warehouse.id,
          status: "CONFIRMED", quantity: 2, acceptedQuantity: 2, unitPriceMinor: 123000, totalPriceMinor: 246000, currency: "KZT", offerSnapshot: {}, inventorySnapshot: {} } },
      }, include: { items: true } });
      const shipment = await db.shipment.create({ data: { supplierOrderId: order.id, warehouseId: warehouse.id, shipmentNumber: `${prefix}-${tag}`,
        method: "PICKUP", status: "DISPATCHED", pickup: true, dispatchedAt: new Date(), recipientName: "Тестовая клиника",
        items: { create: { supplierOrderItemId: order.items[0]!.id, quantity: 2 } } }, include: { items: true } });
      return { order, shipment };
    }

    const [a, b] = await Promise.all([receiptFixture(one.id, "one"), receiptFixture(two.id, "two")]);
    expect(active(await readProgram(page.request)).suppliers.find(row => row.id === one.id)?.status).toBe("WAITING_RECEIPT");
    const receiveCommand = (value: typeof a, quantity: number) => ({ action: "RECEIVE_SHIPMENT", expectedVersion: value.order.version,
      idempotencyKey: randomUUID(), shipmentId: value.shipment.id, items: [{ shipmentItemId: value.shipment.items[0]!.id, deliveredQuantity: String(quantity) }] });
    const buyerHeaders = { authorization: `Bearer ${buyer.accessToken}` };
    const cmd = receiveCommand(a, 1);
    await post(request, `/api/supplier-orders/${a.order.id}/workflow`, cmd, 403, { authorization: `Bearer ${one.accessToken}` });
    await post(request, `/api/supplier-orders/${a.order.id}/workflow`, cmd, 201, buyerHeaders);
    const firstReceipt = active(await readProgram(page.request)).suppliers.find(row => row.id === one.id)!;
    expect(firstReceipt.status).toBe("WINDOW_ACTIVE");
    expect(active(await readProgram(page.request)).suppliers.find(row => row.id === two.id)?.windowStartsAt).toBeNull();
    await post(request, `/api/supplier-orders/${b.order.id}/workflow`, receiveCommand(b, 2), 201, buyerHeaders);
    await post(request, `/api/supplier-orders/${a.order.id}/workflow`, cmd, 201, buyerHeaders);
    const received = active(await readProgram(page.request)).suppliers;
    expect(received.find(row => row.id === one.id)).toEqual(firstReceipt);
    const secondReceipt = received.find(row => row.id === two.id)!;
    expect(secondReceipt.windowStartsAt).not.toBe(firstReceipt.windowStartsAt);
    for (const row of [firstReceipt, secondReceipt]) {
      expect(row.status).toBe("WINDOW_ACTIVE");
      expect(Date.parse(row.windowEndsAt!) - Date.parse(row.windowStartsAt!)).toBe(windowMs);
    }
    expect(active(await readProgram(other.request)).suppliers.some(row => row.id === one.id || row.id === two.id)).toBe(false);
    const disabledInvite = await post(request, publicRoot, invite("disabled", second.code));
    await db.supplierAgentProfile.update({ where: { userId: agentB.id }, data: { status: "INACTIVE" } });
    const afterDisabled = await post(request, `${publicRoot}/complete-development`, { registrationToken: disabledInvite.registrationToken });
    expect(await db.supplierAgentAttribution.findUnique({ where: { supplierOrganizationId: afterDisabled.organizationId } })).toBeNull();
    expect((await readProgram(other.request)).program).toEqual({ status: "INACTIVE" });
    await page.reload();
    await expect(page.getByRole("heading", { name: one.organizationDisplayName })).toBeVisible();
    await expect(page.getByRole("heading", { name: two.organizationDisplayName })).toBeVisible();
    await expect(page.getByText("Период активен", { exact: true })).toHaveCount(2);
    await page.screenshot({ path: info.outputPath("agent-suppliers.png"), fullPage: true });
    console.log(`P36 ${prefix}: two account-scoped invitations, one racing attribution, independent 90-day windows`);
  } finally {
    for (const value of newContexts) await value.close();
    for (const file of ownMail) await unlink(file);
    const records = await db.registrationIntent.findMany({ where: { email: { startsWith: prefix } }, select: { id: true, organizationId: true } });
    const organizations = records.flatMap(row => row.organizationId ? [row.organizationId] : []);
    const users = (await db.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } })).map(row => row.id);
    const orders = (await db.supplierOrder.findMany({ where: { supplierOrganizationId: { in: organizations } }, select: { id: true } })).map(row => row.id);
    const orderScope = { supplierOrderId: { in: orders } };
    const shipments = (await db.shipment.findMany({ where: orderScope, select: { id: true } })).map(row => row.id);
    await db.supplierAgentAttribution.deleteMany({ where: { agentUserId: { in: users } } });
    await db.supplierAgentProfile.deleteMany({ where: { userId: { in: users } } });
    await db.shipment.deleteMany({ where: orderScope });
    await db.orderWorkflowEvent.deleteMany({ where: orderScope });
    await db.commerceMetricEvent.deleteMany({ where: orderScope });
    await db.supplierOrder.deleteMany({ where: { id: { in: orders } } });
    await db.checkout.deleteMany({ where: { cartId: { in: createdCarts } } });
    await db.cart.deleteMany({ where: { id: { in: createdCarts } } });
    await db.supplierOffer.deleteMany({ where: { supplierOrganizationId: { in: organizations } } });
    await db.warehouse.deleteMany({ where: { supplierOrganizationId: { in: organizations } } });
    await db.outboxEvent.deleteMany({ where: { aggregateId: { in: [...organizations, ...orders, ...shipments] } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: users } }, { entityId: { in: [...organizations, ...orders, ...shipments] } }] } });
    await db.platformOfferAcceptance.deleteMany({ where: { registrationIntentId: { in: records.map(row => row.id) } } });
    await db.organizationSubscription.deleteMany({ where: { organizationId: { in: organizations } } });
    await db.registrationIntent.deleteMany({ where: { id: { in: records.map(row => row.id) } } });
    await db.authSession.deleteMany({ where: { userId: { in: users } } });
    await db.organization.deleteMany({ where: { id: { in: organizations } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await fixture.dispose();
  }
});
