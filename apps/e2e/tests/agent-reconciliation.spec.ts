import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { expect, test, type APIRequestContext, type PlaywrightTestArgs, type PlaywrightTestOptions, type PlaywrightWorkerArgs, type TestInfo } from "@playwright/test";
import { agentAccountProgramSchema, agentReconciliationSchema } from "@marketplace/schemas";
import { passwordHash } from "../../api/src/modules/identity/password-codec";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

const reconciliationScenarios = [
  { title: "R6.2: 8 + 2 в сохранённом месяце, подтверждённый возврат 1 в следующем", kind: "within-window" },
  { title: "R6.2: приёмка на 87-е сутки и возврат на 92-е", kind: "late-return" },
  { title: "R6.2: возврат одной единицы по приёмкам по обе стороны границы окна", kind: "mixed-receipts" },
  { title: "R6.2: сохранённый возврат на сверке, срок приёмки и спор по последней бесспорной строке", kind: "saved-review" },
] as const;

let draftWriteQuota: { remaining: number; resetAt: number } | undefined;

for (const scenario of reconciliationScenarios) {
  test(scenario.title, async ({ page, browser, request, baseURL }, info) => {
    // All cookie-authenticated browser fixtures share the same loopback quota.
    // This case saves two months. Start it in a window that can accept both writes.
    if (scenario.kind === "saved-review" && draftWriteQuota && draftWriteQuota.remaining < 2) {
      const delay = draftWriteQuota.resetAt - Date.now();
      if (delay > 0) {
        info.setTimeout(info.timeout + delay);
        await wait(delay);
      }
    }
    await verifyReconciliation({ page, browser, request, baseURL }, info, scenario.kind);
  });
}

type ReconciliationFixtures = Pick<PlaywrightTestArgs, "page" | "request"> &
  Pick<PlaywrightWorkerArgs, "browser"> & Pick<PlaywrightTestOptions, "baseURL">;
type CommerceFixture = Awaited<ReturnType<typeof offerPromotionFixture>>;
type OrderActor = CommerceFixture["buyer"];

async function createShippedOrder({ db, key, main, supplier, buyer }: CommerceFixture, prefix: string,
  dispatchedAt: Date, quantities: number[]) {
  const offer = await db.supplierOffer.findUniqueOrThrow({ where: { id: main.id } });
  const warehouse = await db.warehouse.findFirstOrThrow({ where: { supplierOrganizationId: supplier.organizationId } });
  const cart = await db.cart.create({ data: { buyerOrganizationId: buyer.organizationId, status: "CHECKED_OUT" } });
  const cartItem = await db.cartItem.create({ data: { cartId: cart.id, offerId: offer.id, quantity: 10,
    unitPriceMinor: "1000000", totalPriceMinor: "10000000", currency: "KZT", priceSource: "MANUAL", pricingSnapshot: {} } });
  const order = await db.supplierOrder.create({ data: {
    orderNumber: prefix.toUpperCase(), status: "SHIPPED", paymentStatus: "PAID", subtotalAmountMinor: "10000000", currency: "KZT", commerceDataset: "TEST",
    buyer: { connect: { id: buyer.organizationId } }, supplier: { connect: { id: supplier.organizationId } },
    checkout: { create: { cartId: cart.id, buyerOrganizationId: buyer.organizationId, totalAmountMinor: "10000000",
      currency: "KZT", status: "COMPLETED", idempotencyKey: key, pricingSnapshot: {} } },
    items: { create: { cartItemId: cartItem.id, offerId: offer.id, warehouseId: warehouse.id, productVariantId: offer.productVariantId, status: "CONFIRMED",
      quantity: 10, acceptedQuantity: 10, unitPriceMinor: "1000000", totalPriceMinor: "10000000", currency: "KZT", offerSnapshot: {}, inventorySnapshot: {} } },
  }, include: { items: true } });
  const shipments = await Promise.all(quantities.map(quantity => db.shipment.create({ data: {
    supplierOrderId: order.id, warehouseId: warehouse.id, shipmentNumber: `${prefix}-${quantity}`, method: "PICKUP",
    pickup: true, status: "DISPATCHED", dispatchedAt, recipientName: "Тестовая клиника",
    items: { create: { supplierOrderItemId: order.items[0]!.id, quantity } },
  }, include: { items: true } })));
  return { order, shipments };
}

function orderWorkflow(request: APIRequestContext, orderId: string) {
  const workflow = `/api/supplier-orders/${orderId}/workflow`;
  const auth = (actor: OrderActor) => ({ authorization: `Bearer ${actor.accessToken}` });
  const command = async (actor: OrderActor, action: string, fields: object) => {
    const state = await request.get(workflow, { headers: auth(actor) });
    expect(state.status()).toBe(200);
    return { expectedVersion: (await state.json()).version, idempotencyKey: randomUUID(), action, ...fields };
  };
  const execute = async (actor: OrderActor, data: object) => {
    const result = await request.post(workflow, { headers: auth(actor), data });
    expect(result.status(), await result.text()).toBe(201);
    return result.json();
  };
  return { command, execute, step: async (actor: OrderActor, action: string, fields: object) =>
    execute(actor, await command(actor, action, fields)) };
}

type ShippedOrderShipment = Awaited<ReturnType<typeof createShippedOrder>>["shipments"][number];

async function receiveHistoricalShipment(fixture: CommerceFixture, request: APIRequestContext,
  shipment: ShippedOrderShipment, quantity: string, receiptDate: Date) {
  const { db, buyer } = fixture;
  const result = await orderWorkflow(request, shipment.supplierOrderId).step(buyer, "RECEIVE_SHIPMENT", {
    shipmentId: shipment.id, items: [{ shipmentItemId: shipment.items[0]!.id, deliveredQuantity: quantity }],
  });
  const recorded = await db.commerceMetricEvent.findUniqueOrThrow({ where: { sourceKey: `workflow:${result.eventId}` } });
  expect(recorded.kind).toBe("RECEIVED");
  // Keep the real API transition and set its evidence to the fixture month.
  const event = await db.orderWorkflowEvent.findUniqueOrThrow({ where: { id: result.eventId } });
  await db.$transaction([
    db.orderWorkflowEvent.update({ where: { id: event.id }, data: {
      details: { ...(event.details as object), receiptOccurredAt: receiptDate.toISOString() },
    } }),
    db.commerceMetricEvent.update({ where: { id: recorded.id }, data: { occurredAt: receiptDate } }),
  ]);
  const delivered = await db.shipment.findUniqueOrThrow({ where: { id: shipment.id }, include: { items: true } });
  expect(delivered.status).toBe("DELIVERED");
  expect(delivered.items[0]!.deliveredQuantity.toFixed()).toBe(quantity);
  return recorded;
}

async function verifyReconciliation({ page, browser, request, baseURL }: ReconciliationFixtures, info: TestInfo,
  scenario: typeof reconciliationScenarios[number]["kind"]) {
  test.setTimeout(150_000);
  const fixture = await offerPromotionFixture();
  const { db, key, supplier, buyer } = fixture;
  const prefix = `agent-draft-${key.slice(0, 12)}`;
  const password = `TestPass9-${prefix}`;
  const now = new Date();
  const day = 86_400_000;
  const lateReturn = scenario === "late-return";
  const saveReturnReview = scenario === "saved-review";
  const mixedReceipts = scenario === "mixed-receipts" || saveReturnReview;
  const currentMonth = now.toISOString().slice(0, 7);
  const monthOffset = saveReturnReview ? -1 : 0;
  const monthAt = (offset: number, dayOfMonth = 1) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, dayOfMonth)).toISOString().slice(0, 10);
  const returnMonth = monthAt(monthOffset).slice(0, 7);
  const pastMonth = monthAt(monthOffset - 1).slice(0, 7);
  // Keep the two events in different months even when this spec is rerun
  // later in the month. The return uses the actual clock when possible.
  const lastReturnAfterMonthBoundary = Date.parse(`${currentMonth}-06T00:00:00Z`) - 60_000;
  const returnAt = Math.min(+now, lastReturnAfterMonthBoundary);
  const boundary = new Date(`${pastMonth}-25T12:00:00Z`);
  const windowStart = mixedReceipts ? new Date(+boundary - 90 * day)
    : lateReturn ? new Date(returnAt - 92 * day) : null;
  const attributedAt = windowStart ? new Date(+windowStart - day) : new Date(`${pastMonth}-02T00:00:00Z`);
  const recent = mixedReceipts ? new Date(+boundary - 1_000)
    : lateReturn ? new Date(returnAt - 5 * day) : new Date(`${pastMonth}-12T10:00:00Z`);
  const later = mixedReceipts ? boundary : lateReturn ? new Date(+recent + 1_000) : new Date(`${pastMonth}-18T10:00:00Z`);
  const returnKind = mixedReceipts ? "RETURN_REVIEW" : "RETURN";
  const root = "/api/auth/agent-program/reconciliation";
  const path = (month: string, accountId: string) => `${root}/${month}?expectedAccountId=${accountId}`;
  const read = async (client: APIRequestContext, month: string, accountId: string) => {
    const response = await client.get(path(month, accountId));
    expect(response.status(), await response.text()).toBe(200);
    return agentReconciliationSchema.parse(await response.json());
  };
  const readWindow = async () => {
    const response = await page.request.get("/api/auth/agent-program");
    expect(response.status()).toBe(200);
    const { program } = agentAccountProgramSchema.parse(await response.json());
    if (program.status !== "ACTIVE") throw new Error("Expected an active agent");
    const attribution = program.suppliers.find(row => row.id === supplier.organizationId);
    expect(attribution).toBeDefined();
    return attribution!;
  };

  const users: string[] = [];
  const registrationIds: string[] = [];
  let orderId: string | undefined;
  let secondFixture: CommerceFixture | undefined;
  let secondOrderId: string | undefined;
  const other = await browser.newContext({ baseURL });
  try {
    const [agent, stranger] = await Promise.all(["owner", "stranger"].map(async name => {
      const user = await db.user.create({ data: {
        email: `${prefix}-${name}@example.invalid`, displayName: `Агент ${name}`, passwordHash: passwordHash(password), emailVerifiedAt: now,
      } });
      users.push(user.id);
      await db.supplierAgentProfile.create({ data: { userId: user.id, code: randomBytes(8).toString("hex").toUpperCase() } });
      return user;
    }));
    const actorLogin = await other.request.post("/api/auth/login", { data: { email: stranger.email, password } });
    expect(actorLogin.status()).toBe(201);
    const { csrfToken: foreignCsrf } = await actorLogin.json();
    expect((await request.get(path(pastMonth, agent.id))).status()).toBe(401);
    expect((await other.request.get(path(pastMonth, agent.id))).status()).toBe(401);
    if (!windowStart) {
      expect((await other.request.post(`${root}/${pastMonth}`, {
        headers: { "x-csrf-token": foreignCsrf }, data: { expectedAccountId: agent.id },
      })).status()).toBe(401);
      expect((await other.request.post(`${root}/${currentMonth}`, {
        headers: { "x-csrf-token": foreignCsrf }, data: { expectedAccountId: stranger.id },
      })).status()).toBe(409);
    }
    expect((await other.request.get(path("2026-13", stranger.id))).status()).toBe(400);

    async function attributeSupplier(target: CommerceFixture, linkedAt: Date, firstReceivedAt: Date | null) {
      const registration = await db.registrationIntent.create({ data: {
        email: `agent-${target.key}-registration@example.invalid`, bin: String(randomInt(100000000000, 999999999999)),
        ownerDisplayName: "Учебный владелец", legalName: "", organizationDisplayName: "Учебный поставщик", capability: "SUPPLIER",
        idempotencyKey: randomUUID(), tokenHash: createHash("sha256").update(target.key).digest("hex"), consentVersion: "2026-07-17",
        termsAcceptedAt: linkedAt, privacyAcceptedAt: linkedAt, expiresAt: new Date(Date.now() + 60_000),
      } });
      registrationIds.push(registration.id);
      await db.supplierAgentAttribution.create({ data: {
        supplierOrganizationId: target.supplier.organizationId, agentUserId: agent.id, registrationId: registration.id,
        source: "MANUAL", attributedAt: linkedAt, firstReceivedAt,
      } });
    }
    await attributeSupplier(fixture, attributedAt, windowStart);

    const { order, shipments } = await createShippedOrder(fixture, prefix, recent, [8, 2]);
    orderId = order.id;
    const item = order.items[0]!;
    await db.orderTransferClaim.create({ data: {
      supplierOrderId: order.id, invoiceDocumentId: randomUUID(), amountMinor: "10000000", receivedAmountMinor: "10000000",
      currency: "KZT", paidAt: recent, confirmedAt: recent, status: "CONFIRMED", comment: "Тестовая оплата",
    } });

    const { step, command, execute } = orderWorkflow(request, order.id);

    for (const [index, shipment] of shipments.entries()) {
      const receiptDate = index === 0 ? recent : later;
      const recorded = await receiveHistoricalShipment(fixture, request, shipment, index === 0 ? "8" : "2", receiptDate);
      if (index === 0) {
        const attribution = await db.supplierAgentAttribution.findUniqueOrThrow({ where: { supplierOrganizationId: supplier.organizationId } });
        expect(attribution.firstReceivedAt).toEqual(windowStart ?? recorded.occurredAt);
      }
      if (lateReturn) expect(Math.floor((+receiptDate - +windowStart!) / day)).toBe(87);
    }
    if (!windowStart) {
      await db.supplierAgentAttribution.update({ where: { supplierOrganizationId: supplier.organizationId }, data: { firstReceivedAt: recent } });
    }

    async function signIn() {
      await page.getByLabel("Рабочий email").fill(agent.email);
      await page.getByLabel(/^Пароль/).fill(password);
      await page.getByRole("button", { name: "Войти", exact: true }).click();
    }
    await page.goto("/login");
    await signIn();
    const section = page.getByRole("region", { name: "Месячная сверка" });
    await expect(section).toBeVisible();
    const windowBefore = await readWindow();
    if (windowStart) {
      expect(windowBefore).toMatchObject({
        status: "WINDOW_ENDED", windowStartsAt: windowStart.toISOString(),
        windowEndsAt: new Date(+windowStart + 90 * day).toISOString(),
      });
      await expect(page.getByText("Период завершён", { exact: true })).toBeVisible();
    }
    const show = async (month: string) => {
      await section.getByLabel("Расчётный месяц").fill(month);
      await section.getByRole("button", { name: "Показать сверку" }).click();
    };
    await show(pastMonth);
    await expect(section.getByText("Ставка не утверждена")).toBeVisible();
    const rows = section.getByRole("listitem");
    const receiptRows = [{ kind: "RECEIPT", occurredAt: recent.toISOString(), quantity: "8", goodsAmountMinor: "8000000" }];
    await expect(rows.filter({ hasText: "Количество: 8" })).toHaveText(/80\s000,00/);
    if (!mixedReceipts) {
      receiptRows.push({ kind: "RECEIPT", occurredAt: later.toISOString(), quantity: "2", goodsAmountMinor: "2000000" });
      await expect(rows.filter({ hasText: "Количество: 2" })).toHaveText(/20\s000,00/);
    }
    await expect(rows).toHaveCount(receiptRows.length);
    expect(await db.agentReconciliationDraft.count({ where: { agentUserId: agent.id } })).toBe(0);
    let concurrent: Promise<import("@playwright/test").APIResponse[]> | undefined;
    if (!windowStart) {
      expect((await page.request.post(`${root}/${pastMonth}`, { data: { expectedAccountId: agent.id } })).status()).toBe(401);
      const csrf = (await page.context().cookies()).find(cookie => cookie.name === "mp_csrf")!.value;
      const postDraft = () => page.request.post(`${root}/${pastMonth}`, { headers: { "x-csrf-token": csrf }, data: { expectedAccountId: agent.id } });
      concurrent = Promise.all([postDraft(), postDraft()]);
    }
    const savedResponse = page.waitForResponse(response => response.request().method() === "POST" &&
      new URL(response.url()).pathname === `${root}/${pastMonth}`);
    await section.getByRole("button", { name: "Сохранить черновик" }).click();
    const save = await savedResponse;
    expect(save.status(), await save.text()).toBe(201);
    const quotaHeaders = save.headers();
    const remaining = Number(quotaHeaders["x-ratelimit-remaining-user"]);
    const resetSeconds = Number(quotaHeaders["x-ratelimit-reset-user"]);
    if (Number.isFinite(remaining) && Number.isFinite(resetSeconds)) {
      draftWriteQuota = { remaining, resetAt: Date.now() + resetSeconds * 1_000 + 250 };
    }
    await expect(section.getByText(/Черновик сохранён/)).toBeVisible();
    const saved = await read(page.request, pastMonth, agent.id);
    const draftKey = { agentUserId_month: { agentUserId: agent.id, month: pastMonth } };
    const snapshotBefore = await db.agentReconciliationDraft.findUniqueOrThrow({ where: draftKey });
    for (const response of await concurrent ?? []) {
      expect(response.status(), await response.text()).toBe(201);
      expect(await response.json()).toEqual(saved);
    }
    expect(saved).toMatchObject({ savedAt: expect.any(String), rateStatus: "UNAPPROVED", rows: receiptRows });

    await step(buyer, "REQUEST_RETURN", { kind: "GOODS", reason: "Тестовый возврат одной единицы",
      items: [{ orderItemId: item.id, quantity: "1", condition: "Упаковка целая" }] });
    const claim = await db.orderManualReturn.findFirstOrThrow({ where: { supplierOrderId: order.id } });
    await step(supplier, "DECIDE_RETURN", { returnId: claim.id, accepted: true, reason: "Согласован тестовый возврат" });
    await step(buyer, "SEND_RETURN_GOODS", { returnId: claim.id });
    expect((await read(page.request, returnMonth, agent.id)).rows).toEqual([]);
    const confirmation = await command(supplier, "RECEIVE_RETURN_GOODS", { returnId: claim.id });
    const [result, repeated] = await Promise.all([execute(supplier, confirmation), execute(supplier, confirmation)]);
    expect(repeated).toEqual(result);
    const returned = await db.orderManualReturn.findUniqueOrThrow({ where: { id: claim.id } });
    expect(returned.status).toBe("GOODS_RECEIVED");
    const ledgerReturn = await db.commerceMetricEvent.findUniqueOrThrow({ where: { sourceKey: `workflow:${result.eventId}` } });
    expect(ledgerReturn).toMatchObject({ kind: "RETURNED", occurredAt: returned.goodsReceivedAt });
    let returnDate = returned.goodsReceivedAt!;
    if (saveReturnReview || (lateReturn && returnAt < +now)) {
      // This case needs a completed month; the 87/92 case keeps events in adjacent months.
      returnDate = saveReturnReview ? new Date(`${returnMonth}-06T10:00:00Z`) : new Date(returnAt);
      await db.$transaction([
        db.orderManualReturn.update({ where: { id: claim.id }, data: { goodsReceivedAt: returnDate } }),
        db.commerceMetricEvent.update({ where: { id: ledgerReturn.id }, data: { occurredAt: returnDate } }),
      ]);
    }
    if (lateReturn) expect(Math.floor((+returnDate - +windowStart!) / day)).toBe(92);
    expect(returnDate.toISOString().slice(0, 7)).toBe(returnMonth);
    expect(await db.commerceMetricEvent.count({ where: { supplierOrderId: order.id, kind: "RETURNED" } })).toBe(1);
    const correction = await read(page.request, returnMonth, agent.id);
    expect(correction).toMatchObject({ savedAt: null, canSave: saveReturnReview, rateStatus: "UNAPPROVED",
      rows: [{ id: claim.id, kind: returnKind, quantity: "1", goodsAmountMinor: "-1000000", receiptMonths: [pastMonth],
        occurredAt: returnDate.toISOString(), orderNumber: order.orderNumber }] });
    expect(correction.rows).toHaveLength(1);
    expect(JSON.stringify(correction)).not.toContain(buyer.organizationId);
    expect((await read(other.request, returnMonth, stranger.id)).rows).toEqual([]);
    expect((await read(other.request, pastMonth, stranger.id)).rows).toEqual([]);
    expect(await read(page.request, pastMonth, agent.id)).toEqual(saved);
    const windowAfter = await readWindow();
    expect(windowAfter).toMatchObject({ windowStartsAt: windowBefore.windowStartsAt, windowEndsAt: windowBefore.windowEndsAt,
      ...(windowStart ? { status: "WINDOW_ENDED" } : {}) });
    if (windowStart) {
      const attribution = await db.supplierAgentAttribution.findUniqueOrThrow({ where: { supplierOrganizationId: supplier.organizationId } });
      expect(attribution.firstReceivedAt).toEqual(windowStart);
    }
    expect(snapshotBefore.rows).toEqual(saved.rows);
    expect(await db.agentReconciliationDraft.findUniqueOrThrow({ where: draftKey })).toEqual(snapshotBefore);
    expect(await db.auditLog.count({ where: { actorId: agent.id, action: "agent.reconciliation.saved" } })).toBe(1);

    await show(returnMonth);
    await expect(rows).toHaveCount(1);
    await expect(rows).toHaveText(/Возврат.*Количество: 1.*−10\s000,00.*Исходная приёмка/);
    if (mixedReceipts) {
      await expect(rows.getByText("Возврат на сверке", { exact: true })).toBeVisible();
      await expect(rows.getByText("Связь с приёмкой требует проверки.", { exact: true })).toBeVisible();
      await expect(rows).toContainText(order.orderNumber);
    }
    await page.screenshot({ path: info.outputPath("agent-reconciliation-return.png"), fullPage: true });
    await page.reload();
    await show(pastMonth);
    await expect(section.getByText(/Черновик сохранён/)).toBeVisible();
    await expect(rows).toHaveCount(receiptRows.length);
    if (windowStart) {
      const supplierWindow = page.getByRole("listitem").filter({
        has: page.getByRole("heading", { name: supplier.organizationDisplayName, exact: true }),
      });
      await expect(supplierWindow.getByText("Период завершён", { exact: true })).toBeVisible();
      await expect(supplierWindow.locator("time").first()).toHaveAttribute("datetime", windowStart.toISOString());
      await expect(supplierWindow.locator("time").last()).toHaveAttribute("datetime", new Date(+windowStart + 90 * day).toISOString());
      expect(await readWindow()).toEqual(windowBefore);
      console.log(`R6.2 ${prefix}: window ${windowBefore.windowStartsAt} to ${windowBefore.windowEndsAt}; receipts ${recent.toISOString()} and ${later.toISOString()}; ${returnKind} on ${returnDate.toISOString()}`);
    }
    await page.screenshot({ path: info.outputPath("agent-reconciliation-saved.png"), fullPage: true });
    console.log(`R6.2 ${prefix}: ${pastMonth} ${receiptRows.map(row => row.quantity).join(" + ")} saved; ${returnMonth} return 1; one return row, foreign access denied`);

    if (saveReturnReview) {
      expect(correction).toMatchObject({ undisputedRowCount: 0, testDeadline: null });
      secondFixture = await offerPromotionFixture();
      const secondSupplierName = "Второй тестовый поставщик";
      await db.organization.update({ where: { id: secondFixture.supplier.organizationId }, data: { displayName: secondSupplierName } });
      const secondAt = new Date(`${returnMonth}-10T10:00:00Z`);
      await attributeSupplier(secondFixture, new Date(+secondAt - day), null);
      const second = await createShippedOrder(secondFixture, `${prefix}-second`, secondAt, [10]);
      secondOrderId = second.order.id;
      const secondReceipt = await receiveHistoricalShipment(secondFixture, request, second.shipments[0]!, "10", secondAt);
      const secondAttributionKey = { supplierOrganizationId: secondFixture.supplier.organizationId };
      const secondAttribution = await db.supplierAgentAttribution.findUniqueOrThrow({ where: secondAttributionKey });
      expect(secondAttribution.firstReceivedAt).toEqual(secondReceipt.occurredAt);
      await db.supplierAgentAttribution.update({ where: secondAttributionKey, data: { firstReceivedAt: secondAt } });

      const preview = await read(page.request, returnMonth, agent.id);
      expect(preview).toMatchObject({ undisputedRowCount: 1, testDeadline: null, canSave: true, rows: [
        correction.rows[0]!,
        { id: secondReceipt.id, kind: "RECEIPT", supplierName: secondSupplierName, quantity: "10",
          orderNumber: second.order.orderNumber, occurredAt: secondAt.toISOString() },
      ] });
      await show(returnMonth);
      await expect(rows).toHaveCount(2);
      await section.getByRole("button", { name: "Сохранить черновик" }).click();
      await expect(section.getByText(/Черновик сохранён/)).toBeVisible();
      const savedReview = await read(page.request, returnMonth, agent.id);
      const nominalDate = monthAt(0, 15);
      const weekday = new Date(`${nominalDate}T00:00:00Z`).getUTCDay();
      const dueDate = monthAt(0, weekday === 0 ? 13 : weekday === 6 ? 14 : 15);
      expect(savedReview).toMatchObject({ rateStatus: "UNAPPROVED", canSave: false, savedAt: expect.any(String),
        undisputedRowCount: 1, testDeadline: { nominalDate, dueDate }, rows: preview.rows });
      const reviewKey = { agentUserId_month: { agentUserId: agent.id, month: returnMonth } };
      const storedReview = await db.agentReconciliationDraft.findUniqueOrThrow({ where: reviewKey });
      const sessionBefore = await db.authSession.findFirstOrThrow({ where: { userId: agent.id, status: "ACTIVE" } });
      const csrf = (await page.context().cookies()).find(cookie => cookie.name === "mp_csrf")!.value;
      const logout = await page.request.post("/api/auth/logout", { headers: { "x-csrf-token": csrf } });
      expect(logout.status(), await logout.text()).toBe(201);
      expect((await page.request.get(path(returnMonth, agent.id))).status()).toBe(401);
      expect((await db.authSession.findUniqueOrThrow({ where: { id: sessionBefore.id } })).status).toBe("REVOKED");

      await page.goto("/personal/agent");
      await page.getByRole("link", { name: "Войти в личный аккаунт" }).click();
      await signIn();
      await show(returnMonth);
      const sessionAfter = await db.authSession.findFirstOrThrow({ where: { userId: agent.id, status: "ACTIVE" } });
      expect(sessionAfter.id).not.toBe(sessionBefore.id);
      await expect(section.getByText(/Черновик сохранён/)).toBeVisible();
      await expect(rows).toHaveCount(2);
      const reviewRow = rows.filter({ has: page.getByText("Возврат на сверке", { exact: true }) });
      await expect(reviewRow.getByText("Возврат на сверке", { exact: true })).toBeVisible();
      await expect(reviewRow).toContainText(order.orderNumber);
      await expect(reviewRow.getByText("Связь с приёмкой требует проверки.", { exact: true })).toBeVisible();
      const secondRow = rows.filter({ has: page.getByText("Приёмка", { exact: true }) });
      await expect(secondRow.getByText("Приёмка", { exact: true })).toBeVisible();
      await expect(secondRow).toContainText(secondSupplierName);
      await expect(secondRow).toContainText(second.order.orderNumber);
      await expect(section.getByText("Бесспорных строк: 1", { exact: true })).toBeVisible();
      const deadline = section.getByText(/Срок бесспорной части по тестовому календарю/);
      await expect(deadline.locator("time")).toHaveAttribute("datetime", dueDate);
      expect(await read(page.request, returnMonth, agent.id)).toEqual(savedReview);
      expect(await db.agentReconciliationDraft.findUniqueOrThrow({ where: reviewKey })).toEqual(storedReview);
      expect(await read(page.request, pastMonth, agent.id)).toEqual(saved);
      await page.screenshot({ path: info.outputPath("agent-reconciliation-saved-review.png"), fullPage: true });
      console.log(`R6.2 ${prefix}: ${returnMonth} saved review + receipt; two rows, one undisputed with test deadline ${dueDate} after fresh login`);

      const reason = "Нужно сверить фактически принятое количество по второй поставке";
      await secondRow.getByRole("button", { name: "Оспорить строку" }).click();
      await secondRow.getByLabel("Причина спора").fill(reason);
      await secondRow.getByRole("button", { name: "Открыть спор" }).click();
      await expect(secondRow.getByText("Спор открыт", { exact: true })).toBeVisible();
      await expect(section.getByText("Бесспорных строк: 0", { exact: true })).toBeVisible();
      await expect(deadline).toHaveCount(0);
      const disputed = await read(page.request, returnMonth, agent.id);
      expect(disputed).toMatchObject({
        rows: savedReview.rows, savedAt: savedReview.savedAt, rateStatus: "UNAPPROVED",
        undisputedRowCount: 0, testDeadline: null, disputes: [{ rowId: secondReceipt.id, status: "OPEN", reason }],
      });
      expect(await db.agentReconciliationDraft.findUniqueOrThrow({ where: reviewKey })).toEqual(storedReview);
      expect(await db.agentReconciliationDispute.count({ where: { agentUserId: agent.id, month: returnMonth } })).toBe(1);

      await page.reload();
      await show(returnMonth);
      await expect(rows).toHaveCount(2);
      await expect(reviewRow.getByText("Возврат на сверке", { exact: true })).toBeVisible();
      await expect(reviewRow.getByText("Спор открыт", { exact: true })).toHaveCount(0);
      await expect(secondRow.getByText("Спор открыт", { exact: true })).toBeVisible();
      await expect(secondRow.getByText(reason)).toBeVisible();
      await expect(section.getByText("Бесспорных строк: 0", { exact: true })).toBeVisible();
      await expect(deadline).toHaveCount(0);
      expect(await read(page.request, returnMonth, agent.id)).toEqual(disputed);
      expect(await read(page.request, pastMonth, agent.id)).toEqual(saved);
      await page.screenshot({ path: info.outputPath("agent-reconciliation-without-deadline.png"), fullPage: true });
      console.log(`R6.2 ${prefix}: last receipt disputed; two saved rows, zero undisputed, no deadline after refresh`);
    }
  } finally {
    await other.close();
    if (orderId) {
      await db.orderManualReturn.deleteMany({ where: { supplierOrderId: orderId } });
      await db.orderTransferClaim.deleteMany({ where: { supplierOrderId: orderId } });
      await db.shipment.deleteMany({ where: { supplierOrderId: orderId } });
    }
    if (secondOrderId) await db.shipment.deleteMany({ where: { supplierOrderId: secondOrderId } });
    await db.auditLog.deleteMany({ where: { actorId: { in: users } } });
    await db.agentReconciliationDispute.deleteMany({ where: { agentUserId: { in: users } } });
    await db.agentReconciliationDraft.deleteMany({ where: { agentUserId: { in: users } } });
    await db.supplierAgentAttribution.deleteMany({ where: { agentUserId: { in: users } } });
    await db.registrationIntent.deleteMany({ where: { id: { in: registrationIds } } });
    await db.supplierAgentProfile.deleteMany({ where: { userId: { in: users } } });
    await db.authSession.deleteMany({ where: { userId: { in: users } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await secondFixture?.dispose();
    await fixture.dispose();
  }
}
