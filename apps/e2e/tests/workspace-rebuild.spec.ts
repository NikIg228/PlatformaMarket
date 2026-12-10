import { test, expect, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";

test("performance admin supplier loads once and preserves operations", async ({ page }, testInfo) => {
  await page.addInitScript(() => sessionStorage.setItem("dentmarket_admin_session", JSON.stringify({ accessToken: "admin-ui-fixture", sessionId: "00000000-0000-4000-8000-000000000003", user: { id: "00000000-0000-4000-8000-000000000002", displayName: "Оператор проверки" }, activeOrganizationId: "00000000-0000-4000-8000-000000000001", expiresAt: Date.now() + 3600000 })));
  const supplierId = "44444444-4444-4444-8444-444444444444";
  const reads: string[] = [];
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
    if (path === "/organizations") return route.fulfill({ json: [{ id: "00000000-0000-4000-8000-000000000001", capabilities: [{ capability: "MARKETPLACE_OPERATOR" }] }] });
    if (path.startsWith("/notifications/")) return route.fulfill({ json: { items: [], nextCursor: null, unreadCount: 0, asOf: new Date().toISOString() } });
    reads.push(path);
    if (path !== "/suppliers" && !path.startsWith(`/suppliers/${supplierId}/`) && path !== "/catalog/products" && path !== "/moderation/import-reviews")
      return route.fulfill({ status: 503, json: { message: "Виджет не участвует в измерении" } });
    const data = path === "/suppliers" ? [{ organizationId: supplierId, organization: { displayName: "Поставщик измерения", bin: "970000000002" }, warehouses: [], dataSources: [], _count: { importBatches: 0 } }]
      : path === "/moderation/import-reviews" ? { items: [], options: { industries: [], categories: [], units: [] } } : [];
    await route.fulfill({ json: data });
  });
  await page.goto("/admin");
  await page.getByRole("link", { name: "Загрузка товаров", exact: true }).click();
  const section = page.getByRole("region", { name: "Товары поставщика", exact: true });
  await expect(section.getByRole("heading", { name: "Партии и резервы", exact: true })).toBeVisible();
  await expect(section.getByRole("button", { name: "Обновить", exact: true })).toHaveCount(0);
  const measurements = Object.fromEntries([...new Set(reads)].map(path => [path, reads.filter(item => item === path).length]));
  const output = testInfo.outputPath("admin-requests.json");
  await writeFile(output, JSON.stringify(measurements, null, 2));
  await testInfo.attach("admin-requests", { path: output, contentType: "application/json" });
  expect(measurements[`/suppliers/${supplierId}/inventory/balances`]).toBe(1);
  expect(measurements[`/suppliers/${supplierId}/import-batches`]).toBe(1);
  expect(measurements[`/suppliers/${supplierId}/external-items`]).toBe(1);
  await expect(section.getByRole("button", { name: "Добавить склад", exact: true })).toBeVisible();
  await expect(section.getByRole("button", { name: "Загрузить и обработать", exact: true })).toBeVisible();
  await expect(section.getByRole("button", { name: "Создать предложение", exact: true })).toBeVisible();
});

const organizationId = "11111111-1111-4111-8111-111111111111";
const sessionId = "22222222-2222-4222-8222-222222222222";
const cityId = "33333333-3333-4333-8333-333333333333";
const profile = {
  organizationId,
  legalName: "Тестовая организация",
  displayName: "Тестовая организация",
  bin: "970000000001",
  version: 1,
  canEdit: true,
  complete: true,
  profile: {
    contactName: "Тестовый пользователь",
    phone: "+77000000000",
    email: "fixture@example.invalid",
    legalAddress: { cityId, line1: "Тестовый адрес 1", postalCode: null },
    deliveryAddress: { cityId, line1: "Тестовый адрес 1", postalCode: null },
  },
};

test("A14 mobile menu closes on immediate Escape after Enter or Space", async ({ page }) => {
  await fixture(page, "SUPPLIER");
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/supplier/products");
  const toggle = page.locator("#workspace-menu-toggle");
  for (const key of ["Enter", "Space"]) {
    await toggle.focus(); await page.keyboard.press(key);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toBeFocused();
  }
  await toggle.click();
  const navigation = page.getByRole("navigation", { name: "Кабинет поставщика" });
  const first = navigation.getByRole("link", { name: "Главная", exact: true });
  await expect(first).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(navigation.getByRole("link", { name: "Товары", exact: true })).toBeFocused();
  await page.keyboard.press("Shift+Tab"); await expect(first).toBeFocused();
  await navigation.getByRole("link", { name: "Заказы", exact: true }).click();
  await expect(page).toHaveURL(/\/supplier\/orders$/);
  await expect(navigation).toBeHidden(); await expect(toggle).toBeFocused();
  await toggle.click(); await expect(first).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(navigation).toBeVisible(); await expect(toggle).toBeHidden();
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(navigation).toBeHidden(); await expect(toggle).toBeFocused();
});

for (const width of [1440, 390]) test(`A13 offer information distinguishes expired price, packaging and reserved stock ${width}`, async ({ page }, testInfo) => {
  await fixture(page, "SUPPLIER"); await page.setViewportSize({ width, height: 950 });
  const offer = { id: "offer-a", status: "ACTIVE", sourceType: "MANUAL", supplierSku: "A13", productVariant: { product: { canonicalName: "Упаковка 10 штук" } },
    saleUnit: { nameRu: "упаковка", symbol: "уп." }, packaging: { name: "10 штук", quantityInBaseUnit: "10", unit: { symbol: "шт." } },
    baseUnitsPerSaleUnit: "10", minimumOrderQuantity: "2", orderIncrement: "2", publication: { marketplaceVisible: true },
    prices: [{ id: "price", status: "ACTIVE", amountMinor: "9007199254740993", currency: "KZT", source: "MANUAL", lastConfirmedAt: "2020-01-01T00:00:00Z", freshnessExpiresAt: "2020-01-02T00:00:00Z" }],
    inventoryBalances: [{ id: "balance", warehouse: { name: "Основной склад" }, quantityOnHand: "3", quantityAvailable: "0", quantityReserved: "3", freshnessStatus: "STALE", source: "IMPORT", updatedAt: "2020-01-01T00:00:00Z", freshnessExpiresAt: "2020-01-02T00:00:00Z" }],
  };
  await page.route("**/api/workspaces/supplier/offers*", route => route.fulfill({ json: { items: [offer, { ...offer, id: "offer-b", supplierSku: "A13-B", productVariant: { product: { canonicalName: "Поштучный товар" } }, saleUnit: { nameRu: "штука", symbol: "шт." }, packaging: null, baseUnitsPerSaleUnit: "1", minimumOrderQuantity: "1", orderIncrement: "1", prices: [{ ...offer.prices[0], amountMinor: "10000", lastConfirmedAt: null, freshnessExpiresAt: null }], inventoryBalances: [] }], nextCursor: null } }));
  await page.goto("/supplier/products");
  const row = page.getByRole("row").filter({ hasText: "Упаковка 10 штук" });
  await expect(row).toContainText(/90\s071\s992\s547\s409[,.]93/);
  await expect(row).toContainText("Подтвердите цену"); await expect(row).toContainText("Обновите остаток");
  await row.getByRole("button", { name: "Упаковка 10 штук", exact: true }).click();
  const detail = page.getByRole("dialog");
  const price = detail.getByRole("region", { name: "Цена", exact: true });
  await expect(price).toContainText(/90\s071\s992\s547\s409[,.]93/);
  await expect(price).toContainText("/ уп.");
  await expect(price).toContainText("Ручной ввод · Подтверждение истекло");
  await expect(detail.getByText("Единица продажи", { exact: true }).locator("..")).toContainText("10 штук (10 шт.)");
  await expect(detail.getByText("Минимальный заказ", { exact: true }).locator("..")).toContainText("2 уп.");
  await expect(detail.getByText("Шаг заказа", { exact: true }).locator("..")).toContainText("2 уп.");
  const stock = detail.getByRole("region", { name: "Остатки по складам", exact: true });
  await expect(stock).toContainText("Основной склад");
  await expect(stock.getByText("Доступно", { exact: true }).locator("..")).toContainText("0 уп.");
  await expect(stock.getByText("В резерве", { exact: true }).locator("..")).toContainText("3 уп.");
  await expect(stock).toContainText("Нужно подтвердить"); await expect(stock).toContainText("Импорт");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Поштучный товар", exact: true }).click();
  const unknown = page.getByRole("dialog");
  await expect(unknown.getByText("Единица продажи", { exact: true }).locator("..")).toContainText("1 шт.");
  await expect(unknown.getByRole("region", { name: "Цена", exact: true })).toContainText("Срок подтверждения не указан");
  await expect(unknown.getByRole("region", { name: "Остатки по складам", exact: true })).toContainText("Остатки ещё не указаны");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`workspace-audit-a13-${width}.png`), fullPage: true });
});

function pickupProposal(order: { id: string; subtotalAmountMinor: string }, readyAt = new Date(Date.now() + 86_400_000).toISOString()) {
  return {
    proposal: { lines: [{ lineId: sessionId, sourceItemId: sessionId, offerId: cityId, warehouseId: organizationId,
      quantity: "1", unitPriceMinor: order.subtotalAmountMinor, giftForLineId: null, priceTerms: "", readyAt }],
      delivery: { method: "PICKUP", address: "Учебный адрес, 1", readyAt }, terms: "Подтверждены состав и условия доставки" },
    money: { currency: "KZT", goodsAmountMinor: order.subtotalAmountMinor, deliveryAmountMinor: "0",
      totalAmountMinor: order.subtotalAmountMinor, deliveryRecipient: "NONE" },
    deliveryValidUntil: null, deliveryGuaranteeReference: null, deliveryTax: null,
    lineTaxes: {}, lineNames: { [sessionId]: "Товар" },
  };
}

function agreedPickup(page: Page, order: { id: string; subtotalAmountMinor: string }) {
  return page.route(`**/api/supplier-orders/${order.id}/proposals`, route => route.fulfill({ json: {
    orderId: order.id, version: 1, state: "AGREED", agreed: pickupProposal(order), proposals: [], requests: [],
    canPublish: false, canAccept: false, canRequestChange: false, paymentBlockedReason: null, serverNow: new Date().toISOString(),
  } }));
}

test("A15 order PDF boundaries and retry preserve the file and workflow identity", async ({ page }) => {
  await fixture(page, "SUPPLIER");
  const id = "55555555-5555-4555-8555-555555555555";
  const order = { id, orderNumber: "PDF-BOUNDARY", version: 1, supplierOrganizationId: organizationId, buyerOrganizationId: cityId, status: "CONFIRMED", paymentStatus: "UNPAID", currency: "KZT", subtotalAmountMinor: "10000", items: [], shipments: [] };
  await agreedPickup(page, order);
  const commands: Array<{ idempotencyKey: string }> = [], uploads: number[] = [];
  await page.route(`**/api/supplier-orders/${id}/workflow`, async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { order, status: order.status, paymentStatus: "UNPAID", version: 1, claims: [], documents: [], events: [], invoiceDocumentId: null } });
    commands.push(route.request().postDataJSON());
    if (commands.length === 1) return route.fulfill({ status: 503, json: { message: "Повторите подтверждение" } });
    return route.fulfill({ json: {} });
  });
  await page.route("**/api/documents/upload", async route => {
    const data = route.request().postDataJSON(), body = Buffer.from(data.contentBase64, "base64"); uploads.push(body.length);
    if (body.subarray(0, 5).toString() !== "%PDF-") return route.fulfill({ status: 400, json: { message: "Содержимое не является PDF" } });
    if (body.length > 100) return route.fulfill({ status: 503, json: { message: "Ошибка загрузки, повторите" } });
    return route.fulfill({ json: { id: "66666666-6666-4666-8666-666666666666" } });
  });
  await page.goto(`/supplier/orders/${id}`);
  await page.getByRole("button", { name: "Подготовить счёт", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Счёт и проверка перевода" })).toBeVisible();
  await page.locator("summary").filter({ hasText: /^Загрузить готовый счёт$/ }).click();
  const file = page.getByLabel("Счёт, PDF до 10 МБ", { exact: true });
  const send = page.getByRole("button", { name: "Выставить счёт", exact: true });
  for (const size of [9_999_999, 10_000_000]) {
    const buffer = Buffer.alloc(size, 32); buffer.write("%PDF-1.7\n");
    await file.setInputFiles({ name: "boundary.pdf", mimeType: "application/pdf", buffer });
    await send.click(); await expect(page.getByText("Ошибка загрузки, повторите", { exact: true })).toBeVisible();
    await expect(send).toBeEnabled();
  }
  expect(uploads).toEqual([9_999_999, 10_000_000]);
  for (const [name, size, message] of [["too-large.pdf", 10_000_001, "Размер файла не должен превышать 10 МБ (10 000 000 байт)."], ["empty.pdf", 0, "Файл пуст. Выберите документ с содержимым."], ["wrong.txt", 5, "Поддерживаются только PDF и DOCX."]] as const) {
    await file.setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.alloc(size, 32) });
    await send.click(); await expect(page.getByText(message, { exact: true })).toBeVisible(); await expect(send).toBeEnabled();
    expect(uploads).toHaveLength(2);
  }
  await file.setInputFiles({ name: "renamed.pdf", mimeType: "application/pdf", buffer: Buffer.from("not PDF") });
  await send.click(); await expect(page.getByText("Содержимое не является PDF", { exact: true })).toBeVisible();
  expect(commands).toHaveLength(0);
  await file.setInputFiles({ name: "invoice.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7\nfixture") });
  await send.click(); await expect(page.getByText("Результат действия пока не подтверждён", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Восстановить результат", exact: true })).toBeEnabled();
  expect(await file.evaluate(element => (element as HTMLInputElement).files?.[0]?.name)).toBe("invoice.pdf");
  await page.getByRole("button", { name: "Восстановить результат", exact: true }).click();
  await expect(page.getByText("Изменение сохранено. Обе стороны увидят обновлённый статус.", { exact: true })).toBeVisible();
  expect(commands).toHaveLength(2); expect(commands[1]).toEqual(commands[0]); expect(uploads).toHaveLength(4);
});

for (const width of [1440, 390]) test(`CORE02 supplier exact payment review and retry ${width}`, async ({ page }, testInfo) => {
  await fixture(page, "SUPPLIER"); await page.setViewportSize({ width, height: 950 });
  const id = "55555555-5555-4555-8555-555555555555", claimId = "66666666-6666-4666-8666-666666666666";
  const order = { id, orderNumber: "CORE02-PAYMENT", version: 1, supplierOrganizationId: organizationId, buyerOrganizationId: cityId, status: "AWAITING_PAYMENT", paymentStatus: "UNPAID", currency: "KZT", subtotalAmountMinor: "9007199254740994", items: [], shipments: [] };
  await agreedPickup(page, order);
  const claim = { id: claimId, amountMinor: "9007199254740994", receivedAmountMinor: null as string | null, currency: "KZT", paidAt: "2026-10-01T04:00:00Z", status: "PENDING", documentId: sessionId, comment: "Платёж клиники" };
  const commands: Array<Record<string, unknown>> = [];
  let saved = false;
  await page.route(`**/api/supplier-orders/${id}/workflow`, async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { order, version: saved ? 2 : 1, status: order.status, paymentStatus: "UNPAID", claims: [claim], events: [], invoiceDocumentId: sessionId, reductions: [], paymentReviewConfigured: true, paymentSummary: { confirmedAmountMinor: saved ? "9007199254740993" : "0", remainingAmountMinor: saved ? "1" : "9007199254740994", overpaidAmountMinor: "0", status: saved ? "PARTIALLY_RECEIVED" : "PENDING" } } });
    commands.push(route.request().postDataJSON());
    if (commands.length === 1) return route.fulfill({ status: 503, json: { message: "Ответ проверки потерян. Повторите действие." } });
    saved = true; claim.status = "CONFIRMED"; claim.receivedAmountMinor = "9007199254740993";
    return route.fulfill({ json: {} });
  });
  await page.goto(`/supplier/orders/${id}`);
  await page.getByRole("button", { name: "Проверить перевод", exact: true }).click();
  const confirm = page.getByRole("button", { name: "Подтвердить получение денег", exact: true });
  await expect(confirm).toBeDisabled();
  const amount = page.getByLabel("Фактически поступило по переводу 1, KZT");
  await amount.fill("90071992547409,93");
  const acknowledgement = page.getByRole("checkbox", { name: /Проверено по счёту поставщика/ });
  await acknowledgement.focus(); await page.keyboard.press("Space");
  await expect(confirm).toBeEnabled(); await confirm.click();
  await expect(page.getByText("Результат действия пока не подтверждён", { exact: true })).toBeVisible();
  await expect(amount).toHaveValue("90071992547409,93");
  await page.getByRole("button", { name: "Восстановить результат", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Перевод 1 · Поступление подтверждено" })).toBeVisible();
  expect(commands).toHaveLength(2); expect(commands[0]).toEqual(commands[1]);
  expect(commands[1].receivedAmountMinor).toBe("9007199254740993");
  await expect(page.getByText("Осталось оплатить", { exact: true }).locator("+ dd")).toHaveText("0,01 ₸");
  await expect(confirm).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`core02-supplier-${width}.png`), fullPage: true });
});

for (const width of [1440, 390]) test(`CORE02 buyer partial report invalidates changed receipt amount ${width}`, async ({ page }, testInfo) => {
  await fixture(page, "BUYER"); await page.setViewportSize({ width, height: 950 });
  const id = "55555555-5555-4555-8555-555555555555";
  const order = { id, orderNumber: "CORE02-REPORT", version: 1, supplierOrganizationId: cityId, buyerOrganizationId: organizationId, status: "AWAITING_PAYMENT", paymentStatus: "UNPAID", currency: "KZT", subtotalAmountMinor: "9007199254740994", items: [], shipments: [] };
  await agreedPickup(page, order);
  await page.route(`**/api/supplier-orders/${id}/payment-options`, route => route.fulfill({ json: {
    orderId: id, version: 1, selectable: true, reason: null, cardPayment: null,
    methods: [{ method: "BANK_TRANSFER", available: true, reason: null }],
  } }));
  const uploads: Array<Record<string, unknown>> = [], commands: Array<Record<string, unknown>> = [];
  await page.route(`**/api/supplier-orders/${id}/workflow`, async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { order, version: 1, status: order.status, paymentStatus: "UNPAID", claims: [], events: [], invoiceDocumentId: sessionId, reductions: [], paymentReviewConfigured: false, paymentSummary: { confirmedAmountMinor: "0", remainingAmountMinor: order.subtotalAmountMinor, overpaidAmountMinor: "0", status: "UNREPORTED" } } });
    commands.push(route.request().postDataJSON());
    return route.fulfill({ status: 400, json: { message: "Проверьте сумму квитанции. Ввод сохранён." } });
  });
  await page.route("**/api/documents/upload", async route => { uploads.push(route.request().postDataJSON()); return route.fulfill({ json: { id: uploads.length === 1 ? cityId : organizationId } }); });
  await page.goto(`/clinic/orders/${id}`);
  await page.getByRole("button", { name: "Юрлицо · Банковский перевод", exact: true }).click();
  await page.getByRole("button", { name: "Перевод по счёту", exact: true }).click();
  const amount = page.getByLabel("Сумма этого перевода, KZT");
  await expect(amount).toBeVisible();
  await expect(amount).toBeEditable();
  await amount.fill("100,01");
  await page.getByLabel("Дата и время перевода").fill("2026-10-01T09:00");
  await page.getByLabel("Квитанция, PDF до 10 МБ", { exact: true }).setInputFiles({ name: "partial.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7\nfixture") });
  const send = page.getByRole("button", { name: "Сообщить о переводе", exact: true });
  await send.click(); await expect(page.getByText("Проверьте сумму квитанции. Ввод сохранён.", { exact: true })).toBeVisible();
  await expect(amount).toHaveValue("100,01");
  await amount.fill("100,02"); await send.click();
  await expect.poll(() => commands.length).toBe(2);
  expect(uploads.map(item => item.amountMinor)).toEqual(["10001", "10002"]);
  expect(commands.map(item => item.amountMinor)).toEqual(["10001", "10002"]);
  expect(commands[0].documentId).not.toBe(commands[1].documentId);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`core02-buyer-${width}.png`), fullPage: true });
});

test("CORE02 mobile bilateral reduction and supplier policy require explicit choices", async ({ page }) => {
  await fixture(page, "SUPPLIER"); await page.setViewportSize({ width: 390, height: 950 });
  await page.route("**/api/access-control/policy", route => route.fulfill({ json: { mode: "ROLE_BASED", permissions: ["organization.view", "order.confirm", "payment.transfer.confirm", "supplier.profile.manage", "document.view", "document.upload"] } }));
  const id = "55555555-5555-4555-8555-555555555555", itemId = "66666666-6666-4666-8666-666666666666";
  const order = { id, orderNumber: "CORE02-CONSENT", version: 1, supplierOrganizationId: organizationId, buyerOrganizationId: cityId, status: "AWAITING_PAYMENT", paymentStatus: "UNPAID", currency: "KZT", subtotalAmountMinor: "10000", items: [{ id: itemId, quantity: "2", acceptedQuantity: "2", unitPriceMinor: "5000", totalPriceMinor: "10000", currency: "KZT" }], shipments: [] };
  await agreedPickup(page, order);
  const claim = { id: cityId, amountMinor: "5000", receivedAmountMinor: "5000", currency: "KZT", paidAt: "2026-10-01T04:00:00Z", status: "CONFIRMED", documentId: null };
  let policyBody: Record<string, unknown> | null = null, decision: Record<string, unknown> | null = null;
  await page.route(`**/api/supplier-orders/${id}/workflow`, async route => {
    if (route.request().method() === "POST") { decision = route.request().postDataJSON(); return route.fulfill({ status: 409, json: { message: "Проверьте обновлённые условия уменьшения" } }); }
    return route.fulfill({ json: { order, version: 1, status: order.status, paymentStatus: "UNPAID", claims: [claim], events: [], invoiceDocumentId: sessionId,
      reductions: [{ id: sessionId, proposedByOrganizationId: cityId, status: "PENDING", reason: "Получено меньше средств", previousAmountMinor: "10000", proposedAmountMinor: "5000", items: [{ itemId, previousQuantity: "2", acceptedQuantity: "1", totalPriceMinor: "5000" }] }] } });
  });
  await page.route("**/api/suppliers/current/payment-review-policy", async route => {
    if (route.request().method() === "POST") policyBody = route.request().postDataJSON();
    return route.fulfill({ json: { organizationId, version: policyBody ? 1 : 0, policy: policyBody, eligibleMembers: [{ userId: sessionId, displayName: "Основной сотрудник" }, { userId: cityId, displayName: "Резервный сотрудник" }] } });
  });
  await page.goto(`/supplier/orders/${id}`);
  await page.getByRole("button", { name: "Проверить перевод", exact: true }).click();
  const accept = page.getByRole("button", { name: "Принять уменьшение", exact: true });
  await expect(accept).toBeDisabled();
  const consent = page.getByRole("checkbox", { name: "Согласен с новым составом и суммой" });
  await consent.focus(); await page.keyboard.press("Space"); await accept.click();
  await expect(page.getByText("Проверьте обновлённые условия уменьшения", { exact: true })).toBeVisible();
  expect(decision).toMatchObject({ action: "DECIDE_PAYMENT_REDUCTION", reductionId: sessionId, accepted: true });
  await expect(consent).toBeChecked();
  await page.locator("summary").filter({ hasText: /^Настройки проверки оплаты$/ }).click();
  await page.getByRole("button", { name: "Открыть настройки проверки", exact: true }).click();
  await page.getByLabel("Основной ответственный", { exact: true }).selectOption(sessionId);
  await page.getByLabel("Резервный ответственный", { exact: true }).selectOption(cityId);
  await page.getByRole("button", { name: "Добавить рабочий период", exact: true }).click();
  await page.getByRole("button", { name: "Сохранить график и ответственных", exact: true }).click();
  await expect(page.getByText("Настройки сохранены. Они применятся к новым заявлениям о переводе.", { exact: true })).toBeVisible();
  expect(policyBody).toMatchObject({ primaryUserId: sessionId, backupUserId: cityId, timezone: "Asia/Almaty", workingWindows: [{ day: 1, fromMinute: 540, toMinute: 1080 }], expectedVersion: 0 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const width of [1440, 390]) test(`CORE03 refund receipt requires consent and preserves retry ${width}`, async ({ page }, testInfo) => {
  await fixture(page, "BUYER"); await page.setViewportSize({ width, height: 950 });
  const id = "55555555-5555-4555-8555-555555555555", returnId = "66666666-6666-4666-8666-666666666666";
  const order = { id, orderNumber: "CORE03-RETURN", version: 1, supplierOrganizationId: cityId, buyerOrganizationId: organizationId, status: "CANCELLED", paymentStatus: "PAID", currency: "KZT", subtotalAmountMinor: "9007199254740993", items: [], shipments: [] };
  const value = { id: returnId, supplierOrderId: id, kind: "CANCELLATION", status: "REFUND_SENT", reason: "Отмена до отгрузки", decisionReason: "Остановка подтверждена", amountMinor: "9007199254740993", currency: "KZT", items: [], refundDocumentId: sessionId };
  const commands: Array<Record<string, unknown>> = [];
  await page.route(`**/api/supplier-orders/${id}/workflow`, async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { orderId: id, order, version: order.version, status: order.status, paymentStatus: order.paymentStatus, claims: [], events: [], invoiceDocumentId: null, returns: [value], paymentReviewConfigured: true,
      paymentSummary: { confirmedAmountMinor: "9007199254740993", remainingAmountMinor: "0", overpaidAmountMinor: "0", status: "PAID" } } });
    const input = route.request().postDataJSON(); commands.push(input);
    if (commands.length === 1) return route.fulfill({ status: 503, json: { message: "Ответ потерян. Повторите подтверждение." } });
    if (input.action === "REORDER") return route.fulfill({ json: { cartId: sessionId } });
    value.status = "REFUND_RECEIVED"; order.paymentStatus = "REFUNDED"; order.version = 2;
    return route.fulfill({ json: { orderId: id, version: 2 } });
  });
  await page.goto(`/clinic/orders/${id}`);
  await page.getByRole("tab", { name: /Возвраты/ }).click();
  const receive = page.getByRole("button", { name: "Подтвердить получение возврата", exact: true });
  await expect(receive).toBeDisabled();
  const consent = page.getByRole("checkbox", { name: "Деньги в указанной сумме поступили на счёт клиники" });
  await consent.focus(); await page.keyboard.press("Space"); await receive.click();
  await expect(page.getByText("Результат действия пока не подтверждён", { exact: true })).toBeVisible();
  await expect(consent).toBeChecked();
  await page.getByRole("button", { name: "Восстановить результат", exact: true }).click();
  await expect(page.getByText("Клиника подтвердила получение денег", { exact: true })).toBeVisible();
  expect(commands[0]).toEqual(commands[1]); expect(commands[1].action).toBe("RECEIVE_MANUAL_REFUND");
  await page.getByRole("button", { name: "Повторить заказ", exact: true }).click();
  const cartLink = page.getByRole("link", { name: "Перейти в корзину", exact: true });
  await expect(cartLink).toBeVisible();
  await expect(cartLink).toHaveAttribute("href", "/clinic/cart");
  expect(commands[2].action).toBe("REORDER");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`core03-refund-${width}.png`), fullPage: true });
});

test("CORE03 supplier agrees exact return conditions before money stage", async ({ page }) => {
  await fixture(page, "SUPPLIER"); await page.setViewportSize({ width: 390, height: 950 });
  const id = "55555555-5555-4555-8555-555555555555", returnId = "66666666-6666-4666-8666-666666666666";
  const order = { id, orderNumber: "CORE03-GOODS", version: 1, supplierOrganizationId: organizationId, buyerOrganizationId: cityId, status: "DELIVERED", paymentStatus: "PAID", currency: "KZT", subtotalAmountMinor: "10000", items: [], shipments: [] };
  const value = { id: returnId, supplierOrderId: id, kind: "GOODS", status: "REQUESTED", reason: "Возврат упаковки", decisionReason: null, amountMinor: "5000", currency: "KZT", items: [{ orderItemId: sessionId, quantity: "1", condition: "Упаковка не вскрыта" }], refundDocumentId: null };
  let saved: Record<string, unknown> | undefined;
  await page.route(`**/api/supplier-orders/${id}/workflow`, async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { orderId: id, order, version: 1, status: order.status, paymentStatus: "PAID", claims: [], events: [], invoiceDocumentId: null, returns: [value] } });
    saved = route.request().postDataJSON(); value.status = "AGREED"; return route.fulfill({ json: {} });
  });
  await page.goto(`/supplier/orders/${id}`);
  await page.getByRole("tab", { name: /Возвраты/ }).click();
  const agree = page.getByRole("button", { name: "Согласовать условия и сумму", exact: true });
  await expect(agree).toBeDisabled(); await expect(page.getByText(/Упаковка не вскрыта/)).toBeVisible();
  await page.getByLabel("Комментарий к решению о возврате").fill("Принимаем одну упаковку в указанном состоянии");
  await agree.click(); await expect(page.getByText("Согласован", { exact: true })).toBeVisible();
  expect(saved).toMatchObject({ action: "DECIDE_RETURN", returnId, accepted: true });
  await expect(page.getByRole("button", { name: "Приложить квитанцию отправленного возврата" })).toHaveCount(0);
});

for (const role of ["clinic", "supplier"] as const) for (const width of [1440, 390]) {
  test(`profile-nav ${role} settings and profile preserve navigation ${width}`, async ({ page }, testInfo) => {
    const state = await fixture(page, role === "clinic" ? "BUYER" : "SUPPLIER");
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/api/access-control/policy", route => route.fulfill({ json: { mode: "ROLE_BASED", permissions: ["support.ticket.view", "organization.view", "organization.members.manage"] } }));
    await page.route("**/api/support/tickets*", route => route.fulfill({ json: [] }));
    await page.goto(`/${role}`);
    const sidebar = page.locator("#workspace-sidebar");
    const toggle = page.locator("#workspace-menu-toggle");
    if (width === 390) await toggle.click();
    const footer = page.getByRole("navigation", { name: "Помощь и настройки", exact: true });
    await expect(footer.getByRole("link")).toHaveText(["Поддержка", "Настройки"]);
    await expect(sidebar.getByRole("button", { name: "Выйти", exact: true })).toHaveCount(0);
    await expect(page.locator("main header").getByRole("link", { name: "Поддержка", exact: true })).toHaveCount(0);
    await page.screenshot({ animations: "disabled", path: testInfo.outputPath(`sidebar-${role}-${width}.png`), fullPage: true });
    await footer.getByRole("link", { name: "Поддержка", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${role}/support$`));
    await expect(page.getByRole("heading", { name: "Поддержка", exact: true })).toBeVisible();
    if (width === 390) { await expect(sidebar).toBeHidden(); await expect(toggle).toBeFocused(); await toggle.click(); }
    await expect(footer.getByRole("link", { name: "Поддержка", exact: true })).toHaveAttribute("aria-current", "page");
    await footer.getByRole("link", { name: "Настройки", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Настройки организации", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Данные организации", exact: true })).toBeVisible();
    await page.screenshot({ animations: "disabled", path: testInfo.outputPath(`settings-${role}-${width}.png`), fullPage: true });
    const avatar = page.getByRole("button", { name: "Меню профиля", exact: true });
    await avatar.focus(); await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Мой профиль", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem", { name: "Выйти", exact: true })).toBeFocused();
    await page.screenshot({ animations: "disabled", path: testInfo.outputPath(`profile-menu-${role}-${width}.png`), fullPage: true });
    await page.keyboard.press("Escape"); await expect(menu).toBeHidden(); await expect(avatar).toBeFocused();
    await avatar.click(); await menu.getByRole("menuitem", { name: "Мой профиль", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${role}/profile$`));
    await expect(page.getByRole("heading", { name: "Мой профиль", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Данные профиля", exact: true })).toBeVisible();
    expect(state.calls.filter(path => path === "/access-control/permissions" || path === "/organizations/current/onboarding" || path.includes("/memberships") || path.includes("/data-sources"))).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ animations: "disabled", path: testInfo.outputPath(`profile-${role}-${width}.png`), fullPage: true });
  });
}

for (const role of ["clinic", "supplier"] as const) test(`profile-nav ${role} logout failure preserves session and retry confirms revocation`, async ({ page, baseURL }) => {
  await fixture(page, role === "clinic" ? "BUYER" : "SUPPLIER");
  let attempts = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/auth/session-logout", async route => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({ sessionId, accessToken: "ui-fixture-not-a-real-token" });
    attempts++;
    if (attempts === 1) await held;
    return attempts === 1 ? route.fulfill({ status: 503, json: { message: "Недоступно" } })
      : route.fulfill({ json: { sessionId, status: "REVOKED", loginStatus: "SAME_SESSION" } });
  });
  // Stub the destination so this test stays independent of the login UI.
  await page.route("**/login?signedOut=1", route => route.fulfill({ contentType: "text/html", body: "<h1>Вход</h1>" }));
  await page.goto(`/${role}/profile`);
  const avatar = page.getByRole("button", { name: "Меню профиля", exact: true });
  await avatar.click(); await page.getByRole("menuitem", { name: "Выйти", exact: true }).click();
  try {
    await expect(avatar).toHaveAttribute("aria-busy", "true");
    await avatar.click();
    await expect(page.getByRole("menuitem", { name: "Выходим…", exact: true })).toBeDisabled();
    expect(attempts).toBe(1);
    await page.keyboard.press("Escape");
  } finally { release(); }
  await expect(page.locator('.dm-save-toast[role="alert"]')).toContainText("Сервер не подтвердил выход");
  await expect(page).toHaveURL(new RegExp(`/${role}/profile$`));
  expect(await page.evaluate(key => Boolean(sessionStorage.getItem(key)), `dentmarket:${role === "clinic" ? "buyer" : "supplier"}-session`)).toBe(true);
  await avatar.click();
  await page.getByRole("menuitem", { name: "Выйти", exact: true }).click();
  await expect(page).toHaveURL(new URL("/login?signedOut=1", baseURL!).href);
  expect(attempts).toBe(2);
});

test("profile-nav permission failure keeps logout reachable and retry restores permitted support", async ({ page }) => {
  await fixture(page, "SUPPLIER");
  let fail = true, allowSupport = false;
  await page.route("**/api/access-control/policy", route => fail ? route.fulfill({ status: 503, json: { message: "Недоступно" } })
    : route.fulfill({ json: { mode: "ROLE_BASED", permissions: allowSupport ? ["support.ticket.view"] : [] } }));
  await page.goto("/supplier/profile");
  await expect(page.getByText("Не удалось проверить права доступа.", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Поддержка", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Меню профиля", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Выйти", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  fail = false;
  await page.getByRole("button", { name: "Повторить", exact: true }).click();
  await expect(page.getByText("Не удалось проверить права доступа.", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Мой профиль", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Данные аккаунта", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Поддержка", exact: true })).toHaveCount(0);
  allowSupport = true;
  await page.reload();
  await expect(page.getByRole("link", { name: "Поддержка", exact: true })).toBeVisible();
});

async function fixture(
  page: Page,
  capability: "BUYER" | "SUPPLIER",
  failure?: string,
) {
  const calls: string[] = [];
  const unexpected: string[] = [];
  await page.addInitScript(
    ({ capability, organizationId, sessionId }) => {
      sessionStorage.setItem(
        `dentmarket:${capability.toLowerCase()}-session`,
        JSON.stringify({
          capability,
          organizationId,
          sessionId,
          accessToken: "ui-fixture-not-a-real-token",
          accessTokenExpiresAt: Date.now() + 3600000,
          organizationDisplayName: "Тестовая организация",
          displayName: "Тестовый сотрудник",
        }),
      );
    },
    { capability, organizationId, sessionId },
  );
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
    calls.push(path);
    if (path === failure)
      return route.fulfill({
        status: 503,
        json: { code: "UNAVAILABLE", message: "Сервер временно недоступен" },
      });
    let body: unknown;
    if (path === "/auth/workspace-context")
      body = {
        organizationId,
        organizationDisplayName: "Тестовая организация",
        capabilities: [capability],
      };
    else if (route.request().method() === "GET" && path === "/auth/workspaces") body = [{ organizationId, organizationDisplayName: "Тестовая организация", capabilities: [capability] }];
    else if (route.request().method() === "GET" && path === "/auth/personal-current") body = null;
    else if (path === "/access-control/permissions") body = ["catalog.product.view", "catalog.offer.edit", "catalog.offer.publish", "import.manage", "inventory.view", "inventory.adjust", "inventory.freshness.manage", "pricing.manage", "order.create", "order.approve", "order.confirm", "payment.view", "payment.transfer.confirm", "document.view", "document.upload", "document.sign", "document.accounting.review", "compliance.view", "compliance.credential.manage", "shipment.manage", "delivery.view", "delivery.manage", "supplier.warehouse.manage"];
    else if (path === "/access-control/policy") body = { mode: "ROLE_BASED", permissions: ["organization.view", "organization.members.manage", "catalog.product.view", "catalog.offer.edit", "catalog.offer.publish", "import.manage", "inventory.view", "inventory.adjust", "inventory.freshness.manage", "pricing.manage", "order.create", "order.approve", "order.confirm", "payment.view", "payment.transfer.confirm", "document.view", "document.upload", "document.sign", "document.accounting.review", "compliance.view", "compliance.credential.manage", "shipment.manage", "delivery.view", "delivery.manage", "supplier.warehouse.manage"] };
    else if (path === "/auth/sessions") body = [];
    else if (path === "/auth/profile") body = { id: organizationId, displayName: "Тестовый сотрудник", email: "employee@example.invalid", phone: "+77000000000", avatarAssetId: null, version: 1 };
    else if (path === "/organizations/current/profile") body = profile;
    else if (path === "/organizations/current/onboarding")
      body = {
        organization: profile,
        capability,
        ready: true,
        steps: [
          {
            id: "organization",
            label: "Реквизиты",
            complete: true,
            reason: null,
            action: "profile",
          },
        ],
      };
    else if (path === "/conversations") body = { items: [], hasMore: false, unreadCount: 0 };
    else if (path === "/auth/current") body = new URL(route.request().url()).searchParams.has("workspace") ? { sessionId, user: { id: organizationId, displayName: "Тестовый сотрудник", email: "employee@example.invalid" } } : null;
    else if (path === "/catalog/cities")
      body = [
        { id: cityId, nameRu: "Павлодар", nameKk: "Павлодар", isActive: true },
      ];
    else if (
      path === `/buyers/${organizationId}/carts` ||
      path === `/suppliers/${organizationId}/offers` ||
      path === `/suppliers/${organizationId}/data-sources`
    )
      body = [];
    else if (path === "/workspaces/supplier/offers" || path === "/workspaces/buyer/orders" || path === "/workspaces/supplier/orders") body = { items: [], nextCursor: null };
    else if (path === "/workspaces/buyer/carts") body = { current: null, items: [], nextCursor: null };
    else if (path === "/workspaces/supplier/summary") body = { orders: 0, offers: 0, publishedOffers: 0 };
    else if (route.request().method() === "GET" && path === "/supplier-delivery/settings") body = { version: 0, policy: null };
    else if (route.request().method() === "GET" && path === "/supplier-delivery/readiness") body = { total: 0, ready: 0, items: [] };
    else if (path === "/documents/archive/summary")
      body = {
        total: 0,
        awaitingSignature: 0,
        attention: 0,
        thisMonth: 0,
        byCategory: {},
      };
    else if (path === "/documents/archive")
      body = { items: [], nextCursor: null };
    else {
      unexpected.push(path);
      return route.fulfill({
        status: 500,
        json: { message: `Unexpected fixture path: ${path}` },
      });
    }
    await route.fulfill({ json: body });
  });
  return { calls, unexpected };
}

for (const role of ["clinic", "supplier"] as const) test(`refinement ${role} document search applies and clears with one action`, async ({ page }) => {
  await fixture(page, role === "clinic" ? "BUYER" : "SUPPLIER");
  const queries: string[] = [];
  await page.route("**/api/documents/archive?*", route => {
    queries.push(new URL(route.request().url()).searchParams.get("q") ?? "");
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto(`/${role}/documents`);
  const input = page.getByRole("textbox", { name: "Поиск документов" });
  await expect(input).toBeVisible();
  await input.fill("DOC-12"); await input.press("Enter");
  await expect.poll(() => queries.at(-1)).toBe("DOC-12");
  await page.getByRole("button", { name: "Очистить поиск", exact: true }).click();
  await expect.poll(() => queries.at(-1)).toBe("");
  await input.fill("DOC-15"); await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect.poll(() => queries.at(-1)).toBe("DOC-15");
  await page.getByRole("button", { name: "Сбросить фильтры", exact: true }).first().click();
  await expect(input).toHaveValue("");
});

test("workspace GET is aborted when its filter is superseded", async ({ page }) => {
  await fixture(page, "SUPPLIER");
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/workspaces/supplier/orders*", async route => {
    if (new URL(route.request().url()).searchParams.get("q") === "old") await held;
    await route.fulfill({ json: { items: [], nextCursor: null } }).catch(() => {});
  });
  await page.goto("/supplier/orders");
  await expect(page.getByRole("heading", { name: "Заказы", exact: true })).toBeVisible();
  const input = page.getByLabel("Поиск заказа", { exact: true });
  await input.fill("old");
  const sent = page.waitForRequest(request => request.url().includes("/workspaces/supplier/orders") && new URL(request.url()).searchParams.get("q") === "old");
  await page.getByRole("button", { name: "Найти", exact: true }).click(); await sent;
  const aborted = page.waitForEvent("requestfailed", { predicate: request => request.url().includes("/workspaces/supplier/orders") && new URL(request.url()).searchParams.get("q") === "old" });
  await input.fill("new"); await page.getByRole("button", { name: "Найти", exact: true }).click();
  try { expect((await aborted).failure()?.errorText).toMatch(/ABORTED|CANCELLED/i); }
  finally { release(); }
  await expect(page.getByText("Нет подключения к сети", { exact: false })).toHaveCount(0);
});

for (const width of [1440, 390]) test(`A08 orders retain data offline, deduplicate focus and refresh on reconnect ${width}`, async ({ page, context }) => {
  await page.setViewportSize({ width, height: 900 });
  await fixture(page, "SUPPLIER");
  let version = 1, fail = false, count = 0;
  let release: (() => void) | undefined;
  await page.route("**/api/workspaces/supplier/orders*", async route => {
    count++;
    if (release) await new Promise<void>(resolve => { release = resolve; });
    if (fail) return route.fulfill({ status: 503, json: { message: "Временно недоступно" } });
    return route.fulfill({ json: { nextCursor: null, items: [{ id: "55555555-5555-4555-8555-555555555555", itemCount: 0, orderNumber: `A08-${version}`, status: "AWAITING_CONFIRMATION", paymentStatus: "UNPAID", currency: "KZT", subtotalAmountMinor: "10000", createdAt: "2026-09-30T10:00:00Z", items: [], buyer: { displayName: "Тестовая клиника" } }] } });
  });
  await page.goto("/supplier/orders");
  await expect(page.getByRole("link", { name: "A08-1", exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "Поиск заказа" }).fill("A08");
  await context.setOffline(true);
  await expect(page.getByText(/Нет сети. Показаны ранее загруженные данные/)).toBeVisible();
  await expect(page.getByRole("link", { name: "A08-1", exact: true })).toBeVisible();
  version = 2;
  await context.setOffline(false);
  await expect(page.getByRole("link", { name: "A08-2", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Поиск заказа" })).toHaveValue("A08");
  fail = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText(/Не удалось загрузить данные/)).toBeVisible();
  await expect(page.getByRole("link", { name: "A08-2", exact: true })).toBeVisible();
  fail = false; version = 3; release = () => {};
  const before = count;
  await page.evaluate(() => { for (let i = 0; i < 5; i++) window.dispatchEvent(new Event("focus")); });
  await expect.poll(() => count).toBe(before + 1);
  const refreshing = page.getByRole("status", { name: "Обновляем данные…", exact: true });
  await expect(refreshing).toHaveCount(1);
  await expect(refreshing).toBeVisible();
  await expect(page.getByRole("link", { name: "A08-2", exact: true })).toBeVisible();
  release!(); release = undefined;
  await expect(page.getByRole("link", { name: "A08-3", exact: true })).toBeVisible();
  await expect(refreshing).toHaveCount(0);
});

test("A08 an old page response cannot replace the product list", async ({ page }) => {
  await fixture(page, "SUPPLIER");
  await page.goto("/supplier/products");
  await expect(page.getByText("Добавьте первое предложение", { exact: true })).toBeVisible();
  let release: (() => void) | undefined;
  await page.route("**/api/workspaces/supplier/orders*", async route => {
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.getByRole("link", { name: "Заказы", exact: true }).click();
  await expect.poll(() => Boolean(release)).toBe(true);
  await page.getByRole("link", { name: "Товары", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Товары", exact: true })).toBeVisible();
  release!();
  await expect(page.getByText("Добавьте первое предложение", { exact: true })).toBeVisible();
  await expect(page.getByText("Заказов пока нет", { exact: true })).toHaveCount(0);
});

test("clinic navigation survives reload and isolates an order outage", async ({
  page,
}) => {
  const state = await fixture(
    page,
    "BUYER",
    "/workspaces/buyer/orders",
  );
  await page.goto("/clinic/cart");
  await expect(
    page.getByText("Корзина пока пуста", { exact: true }),
  ).toBeVisible();
  const clinicNav = await page.getByRole("navigation", { name: "Кабинет клиники" }).boundingBox();
  const clinicMain = await page.locator("#workspace-content").boundingBox();
  expect(clinicNav!.x + clinicNav!.width).toBeLessThanOrEqual(clinicMain!.x);
  await page.getByRole("link", { name: "Заказы", exact: true }).click();
  await expect(
    page.getByText("Сервер временно недоступен", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Настройки", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Настройки организации" }),
  ).toBeVisible();
  const contact = page.getByRole("group", { name: "Основной контакт", exact: true });
  await contact.getByRole("button", { name: "Изменить: Контактное лицо", exact: true }).click();
  await expect(contact.getByRole("textbox", { name: "Контактное лицо", exact: false })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Настройки организации" }),
  ).toBeVisible();
  expect(state.calls.some((path) => path.startsWith("/suppliers/"))).toBe(
    false,
  );
  expect(state.unexpected).toEqual([]);
});

test("supplier routes load independently, product creation has one entry action", async ({
  page,
}) => {
  const state = await fixture(page, "SUPPLIER", "/workspaces/supplier/orders");
  await page.goto("/supplier");
  await expect(
    page.locator("main header").getByRole("heading", { level: 1 }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Товары", exact: true }).click();
  await expect(
    page.getByText("Добавьте первое предложение", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("link", { name: "Добавить товар", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Добавить товар", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Настройки", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Настройки организации", exact: true }),
  ).toBeVisible();
  expect(state.calls.some((path) => path.startsWith("/buyers/"))).toBe(false);
  expect(state.unexpected).toEqual([]);
});

test("A09 an open upload dialog keeps its draft when upload permission is revoked", async ({ page }) => {
  await fixture(page, "BUYER");
  let permissions = ["document.view", "document.upload"];
  await page.route("**/api/access-control/policy", route => route.fulfill({ json: { mode: "ROLE_BASED", permissions: permissions } }));
  await page.goto("/clinic/documents");
  await page.getByRole("button", { name: "Загрузить документ", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Название", exact: true }).fill("Сохранённый документ");
  await dialog.getByRole("textbox", { name: "Номер", exact: true }).fill("TEST-9");
  await dialog.getByLabel("Файл PDF или DOCX", { exact: true }).setInputFiles({ name: "draft.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7\nfixture") });
  const submit = dialog.getByRole("button", { name: "Загрузить", exact: true });
  await expect(submit).toBeEnabled();
  permissions = ["document.view"];
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(submit).toBeDisabled();
  await expect(dialog.getByRole("textbox", { name: "Название", exact: true })).toHaveValue("Сохранённый документ");
  await expect(dialog.getByText("Выбран: draft.pdf", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Загрузка недоступна вашей роли/)).toBeVisible();
});

test.describe("A11 business calendar", () => {
  test.use({ timezoneId: "UTC" });
  for (const width of [1440, 390]) test(`archive keeps Kazakhstan day boundaries in a UTC browser ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixture(page, "BUYER");
    const docs = [
      ["Предыдущий день", "2026-09-29T18:59:59.999Z"], ["Начало дня", "2026-09-29T19:00:00.000Z"],
      ["Конец дня", "2026-09-30T18:59:59.999Z"], ["Следующий день", "2026-09-30T19:00:00.000Z"],
    ].map(([title, documentDate], index) => ({ id: `document-${index}`, title, documentDate, documentNumber: `A11-${index}`, version: 1, kind: "INVOICE", status: "GENERATED", accountingStatus: "NOT_APPLICABLE", participants: [], amountMinor: "100", currency: "KZT" }));
    const queries: URLSearchParams[] = [];
    await page.route("**/api/documents/archive?*", route => {
      const query = new URL(route.request().url()).searchParams; queries.push(query);
      return route.fulfill({ json: { items: docs.filter(doc => (!query.has("dateFrom") || doc.documentDate >= query.get("dateFrom")!) && (!query.has("dateTo") || doc.documentDate <= query.get("dateTo")!)), nextCursor: null } });
    });
    await page.goto("/clinic/documents");
    await page.getByRole("button", { name: "Период", exact: true }).click();
    await expect(page.getByText("Часовой пояс: Asia/Almaty", { exact: true })).toBeVisible();
    await page.getByLabel("С даты", { exact: true }).fill("2026-09-30");
    await page.getByLabel("По дату", { exact: true }).fill("2026-09-30");
    await page.getByRole("button", { name: "Применить", exact: true }).click();
    await expect(page.getByText("Начало дня", { exact: true })).toBeVisible();
    await expect(page.getByText("Конец дня", { exact: true })).toBeVisible();
    await expect(page.getByText("Предыдущий день", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Следующий день", { exact: true })).toHaveCount(0);
    expect(queries.at(-1)!.get("dateFrom")).toBe("2026-09-29T19:00:00.000Z");
    expect(queries.at(-1)!.get("dateTo")).toBe("2026-09-30T18:59:59.999Z");
    await expect(page.getByRole("row").filter({ hasText: "Начало дня" }).locator('[data-label="Дата"]')).toHaveText("30.09.2026");
    const count = queries.length;
    await page.getByLabel("С даты", { exact: true }).fill("2026-10-01");
    await page.getByRole("button", { name: "Применить", exact: true }).click();
    await expect(page.getByText("Дата начала не может быть позже даты окончания.", { exact: true })).toBeVisible();
    expect(queries.length).toBe(count);
    await expect(page.getByText("Начало дня", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Сбросить фильтры", exact: true }).click();
    await expect(page.getByText("Предыдущий день", { exact: true })).toBeVisible();
    await expect(page.getByText("Следующий день", { exact: true })).toBeVisible();
    expect(queries.at(-1)!.has("dateFrom")).toBe(false);
    expect(queries.at(-1)!.has("dateTo")).toBe(false);
  });
});

test("documents page is accessible under the clinic navigation", async ({
  page,
}) => {
  const state = await fixture(page, "BUYER");
  await page.goto("/clinic/documents");
  await expect(
    page.getByRole("navigation", { name: "Кабинет клиники" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /Документы|Архив/ }).first(),
  ).toBeVisible();
  expect(state.unexpected).toEqual([]);
});

test("mobile workspace keeps navigation accessible without page overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page, "SUPPLIER");
  await page.goto("/supplier");
  await expect(
    page.locator("main header").getByRole("heading", { level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Кабинет поставщика" })).toBeHidden();
  await page.getByRole("button", { name: "Меню кабинета", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Кабинет поставщика" })).toBeVisible();
  await page.screenshot({ path: "../../outputs/workspace-sidebar-mobile.png", fullPage: true });
  await page.getByRole("link", { name: "Настройки", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Кабинет поставщика" })).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "Настройки организации", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("compact sidebar omits the organization card and supports keyboard dismissal", async ({ page }) => {
  await fixture(page, "SUPPLIER");
  await page.goto("/supplier");
  const sidebar = page.locator("#workspace-sidebar");
  await expect(sidebar.getByText("Тестовая организация", { exact: true })).toHaveCount(0);
  const side = await sidebar.boundingBox();
  const main = await page.locator("#workspace-content").boundingBox();
  expect(side!.x).toBe(0);
  expect(side!.y).toBe(0);
  expect(side!.width).toBe(200);
  expect(side!.x + side!.width).toBeLessThanOrEqual(main!.x);
  await expect(sidebar.getByRole("link", { name: "Главная", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(sidebar.getByRole("link", { name: "Главная", exact: true })).toHaveCSS("background-color", "rgb(228, 243, 237)");
  await expect(sidebar.getByRole("link", { name: "Главная", exact: true })).toHaveCSS("color", "rgb(0, 84, 62)");
  await page.screenshot({ path: "../../outputs/workspace-sidebar-desktop.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Меню кабинета", exact: true }).click();
  await sidebar.getByRole("link", { name: "Товары", exact: true }).focus();
  await page.keyboard.press("Escape");
  await expect(sidebar).toBeHidden();
  await expect(page.getByRole("button", { name: "Меню кабинета", exact: true })).toBeFocused();
});

test("guest cannot load organization data", async ({ page }) => {
  const calls: string[] = [];
  await page.route("**/api/**", (route) => {
    calls.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: null });
  });
  await page.goto("/supplier/products");
  await expect(page).toHaveURL(url => url.pathname === "/login"
    && url.searchParams.get("signedOut") === "1" && url.searchParams.get("returnTo") === "/supplier/products");
  await expect(page.getByRole("heading", { name: "Войдите в аккаунт", exact: true })).toBeVisible();
  expect(calls.every((path) => path === "/api/auth/current")).toBe(true);
});

test("checkout requires accepted current version and preserves idempotency on retry", async ({
  page,
}) => {
  await fixture(page, "BUYER");
  const cartId = "44444444-4444-4444-8444-444444444444";
  const cart = {
    id: cartId,
    buyerOrganizationId: organizationId,
    version: 2,
    status: "ACTIVE",
    currency: "KZT",
    checkout: null,
    createdAt: new Date().toISOString(),
    items: [
      {
        id: "line",
        offerId: cityId,
        quantity: "1",
        unitPriceMinor: "10000",
        totalPriceMinor: "10000",
        currency: "KZT",
        offer: {
          supplierOrganizationId: sessionId,
          supplier: { organization: { displayName: "Поставщик" } },
          productVariant: { product: { canonicalName: "Тестовый товар" } },
        },
      },
    ],
  };
  let accepted = false;
  const checkout: unknown[] = [];
  const orderId = "55555555-5555-4555-8555-555555555555";
  await page.route("**/api/workspaces/buyer/carts?*", (route) =>
    route.fulfill({ json: { current: cart, items: [], nextCursor: null } }),
  );
  await page.route(`**/api/carts/${cartId}`, (route) => route.fulfill({ json: cart }));
  await page.route(`**/api/carts/${cartId}/delivery-availability`, (route) => route.fulfill({ json: {
    cartVersion: cart.version,
    common: ["PICKUP"],
    items: [{ offerId: cityId, supplierOrganizationId: sessionId, name: "Тестовый товар", methods: ["PICKUP"], cdekReason: null,
      warehouseId: sessionId, pickupAddress: "Павлодар, тестовый склад", pickupHours: "", supplierTerms: "" }],
  } }));
  await page.route(`**/api/carts/${cartId}/validate`, (route) =>
    route.fulfill({
      json: {
        cartId,
        cartVersion: cart.version,
        validatedAt: new Date().toISOString(),
        hasChanges: !accepted,
        requiresAcceptance: !accepted,
        canCheckout: accepted,
        items: [],
      },
    }),
  );
  await page.route(`**/api/carts/${cartId}/reprice`, async (route) => {
    expect(route.request().postDataJSON()).toEqual({ expectedVersion: 2, acceptedItems: [] });
    accepted = true;
    cart.version = 3;
    await route.fulfill({ json: cart });
  });
  await page.route(`**/api/carts/${cartId}/checkout`, async (route) => {
    checkout.push(route.request().postDataJSON());
    await route.fulfill(
      checkout.length === 1
        ? { status: 503, json: { message: "Временный сбой" } }
        : { json: { status: "COMPLETED", supplierOrders: [{ id: orderId }] } },
    );
  });
  await page.goto("/clinic/cart");
  await expect(
    page.getByRole("button", { name: "Оформить заказ", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: /Принять.*изменения/ }).click();
  await page.getByRole("checkbox", { name: /^Подтверждаю покупку от организации:/ }).check();
  await expect(
    page.getByRole("button", { name: "Оформить заказ", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Оформить заказ", exact: true }).click();
  await expect(page).toHaveURL(`/clinic/purchase/${cartId}`);
  const submit = page.getByRole("button", { name: "Отправить поставщику", exact: true });
  await expect(submit).toBeDisabled();
  await page.getByRole("combobox", { name: "Способ получения" }).click();
  await page.getByRole("option", { name: "Самовывоз", exact: true }).click();
  await submit.click();
  await expect(page.getByText("Временный сбой", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Проверить отправку", exact: true }).click();
  await expect(page).toHaveURL(`/clinic/orders/${orderId}`);
  const expected = { expectedVersion: 3, idempotencyKey: `purchase:${cartId}`, deliveryPlan: [{ offerIds: [cityId], request: { method: "PICKUP" } }] };
  expect(checkout).toEqual([expected, expected]);
});

test("supplier confirms an order and returns to its own order list", async ({ page }, testInfo) => {
  await fixture(page, "SUPPLIER");
  const id = "55555555-5555-4555-8555-555555555555";
  const order = {
    id,
    orderNumber: "TEST-001",
    version: 1,
    supplierOrganizationId: organizationId,
    buyerOrganizationId: cityId,
    status: "AWAITING_CONFIRMATION",
    paymentStatus: "UNPAID",
    currency: "KZT",
    subtotalAmountMinor: "10000",
    deliveryRequest: { method: "PICKUP" },
    shipments: [],
    items: [
      {
        id: sessionId,
        offerId: cityId,
        quantity: "1",
        unitPriceMinor: "10000",
        totalPriceMinor: "10000",
        currency: "KZT",
        acceptedQuantity: null,
        decisionReason: null,
        warehouseId: organizationId,
        warehouse: { name: "Склад", code: "MAIN" },
        offer: { productVariant: { product: { canonicalName: "Товар" } } },
      },
    ],
  };
  let submission: Record<string, unknown> | undefined;
  const [proposalId, eventId] = ["66666666-6666-4666-8666-666666666666", "77777777-7777-4777-8777-777777777777"];
  await page.route("**/api/workspaces/supplier/inventory?*", route => route.fulfill({ json: {
    items: [{ id: sessionId, quantityAvailable: "99", freshnessStatus: "FRESH", warehouse: { name: "Склад" } }], nextCursor: null,
  } }));
  await page.route(`**/api/workspaces/supplier/inventory/${sessionId}/reservations?*`, route => route.fulfill({ json: {
    items: [{ order: { id }, quantity: "1", expiresAt: new Date(Date.now() + 3_600_000).toISOString() }], nextCursor: null,
  } }));
  await page.route(`**/api/supplier-orders/${id}/workflow`, (route) =>
    route.fulfill({
      json: {
        order,
        version: order.version,
        status: order.status,
        paymentStatus: "UNPAID",
        claims: [],
        events: [],
        invoiceDocumentId: null,
      },
    }),
  );
  await page.route(`**/api/supplier-orders/${id}/proposals`, async route => {
    if (route.request().method() === "POST") {
      submission = route.request().postDataJSON();
      order.version = 2;
      return route.fulfill({ status: 201, json: { orderId: id, version: order.version, proposalId, eventId, requestId: null } });
    }
    const now = new Date().toISOString();
    const snapshot = pickupProposal(order);
    const pending = submission ? [{ id: proposalId, sequence: 1, baseVersion: 1, publishedVersion: 2, status: "PENDING",
      reason: submission.reason, proposedById: organizationId, issuedAt: now, expiresAt: snapshot.proposal.delivery.readyAt,
      decidedAt: null, decidedById: null, previous: { agreed: null, goodsAmountMinor: order.subtotalAmountMinor, lines: [] },
      snapshot: { ...snapshot, proposal: submission.proposal } }] : [];
    return route.fulfill({ json: { orderId: id, version: order.version, state: submission ? "PENDING" : "NONE", agreed: null,
      proposals: pending, requests: [], canPublish: !submission, canAccept: false, canRequestChange: false,
      paymentBlockedReason: "Ожидается согласование доставки", serverNow: now } });
  });
  await page.goto(`/supplier/orders/${id}`);
  await expect(page.getByRole("heading", { name: "Новый заказ", exact: true })).toBeVisible();
  await expect(page.getByText(/^TEST-001/)).toBeVisible();
  await page.getByRole("button", { name: "Проверить и подтвердить", exact: true }).click();
  await page.getByRole("textbox", { name: "Адрес самовывоза", exact: true }).fill("Учебный адрес, 1");
  const readyDate = new Date(Date.now() + 86_400_000);
  await page.getByRole("button", { name: /^Готовность заказа .*: дата$/ }).click();
  if (readyDate.getMonth() !== new Date().getMonth()) await page.getByRole("button", { name: "Следующий месяц", exact: true }).click();
  await page.getByRole("grid").getByRole("button", { name: new Intl.DateTimeFormat("ru", { dateStyle: "long" }).format(readyDate), exact: true }).click();
  await page.getByRole("textbox", { name: /^Готовность заказа .*: время$/ }).fill("12:00");
  await page.getByRole("button", { name: "Предложить изменения", exact: true }).click();
  await expect(page.getByText("Предложение отправлено клинике", { exact: true })).toBeVisible();
  expect(submission).toMatchObject({ action: "PUBLISH", expectedVersion: 1, proposal: {
    lines: [expect.objectContaining({ sourceItemId: sessionId, quantity: "1" })],
    delivery: { method: "PICKUP", address: "Учебный адрес, 1" },
  } });
  await expect(page.getByRole("button", { name: "Подготовить счёт", exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("supplier-order-proposed.png"), fullPage: true });
  const orders = page.getByRole("link", { name: "Заказы", exact: true });
  await expect(orders).toHaveAttribute("href", "/supplier/orders");
  await orders.click();
  await expect(page).toHaveURL(/\/supplier\/orders$/);
});

async function ordersNotificationFixture(page: Page, role: "clinic" | "supplier") {
  await fixture(page, role === "clinic" ? "BUYER" : "SUPPLIER");
  const permissions = ["order.confirm", "order.approve", "order.create", "payment.transfer.confirm", "document.upload", "document.view", "notification.view", "support.ticket.view", "shipment.manage"];
  await page.route("**/api/access-control/policy", route => route.fulfill({ json: { mode: "ROLE_BASED", permissions } }));
  await page.route("**/api/access-control/permissions", route => route.fulfill({ json: permissions }));
  const rows = Array.from({ length: 9 }, (_, index) => ({ id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, category: index === 1 ? "documents" : "orders", title: index === 0 ? "Клиника сообщила о переводе" : `Событие заказа ${index + 1}`, description: "Проверьте актуальные условия заказа.", context: "SO-1048 · Демо-клиника", createdAt: `2026-10-05T${String(15 - index).padStart(2, "0")}:00:00.000Z`, readAt: null as string | null, readScope: "organization", target: { type: "order", id: "55555555-5555-4555-8555-555555555555", label: "Открыть заказ" } }));
  const writes: unknown[] = [];
  let failure = false;
  await page.route("**/api/notifications/**", async route => {
    const url = new URL(route.request().url());
    if (failure) return route.fulfill({ status: 503, json: { message: "Сервис временно недоступен" } });
    if (route.request().method() === "POST") {
      writes.push(route.request().postDataJSON());
      const id = url.pathname.split("/").at(-2);
      for (const row of rows) if (url.pathname.endsWith("/inbox/read") || row.id === id) row.readAt = "2026-10-05T18:00:00.000Z";
      return route.fulfill({ json: { count: rows.length } });
    }
    const filtered = rows.filter(row => (!url.searchParams.get("category") || row.category === url.searchParams.get("category")) && (url.searchParams.get("unreadOnly") !== "true" || !row.readAt));
    const limit = Number(url.searchParams.get("limit") ?? 20), start = url.searchParams.get("cursor") ? limit : 0;
    return route.fulfill({ json: { items: filtered.slice(start, start + limit), nextCursor: filtered.length > start + limit ? "next" : null, unreadCount: rows.filter(row => !row.readAt).length, asOf: "2026-10-05T18:00:00.000Z" } });
  });
  return { rows, writes, setFailure: (value: boolean) => { failure = value; } };
}

for (const role of ["supplier", "clinic"] as const) for (const width of [1440, 390]) test(`orders-ux notification popover and history ${role} ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 950 });
  const state = await ordersNotificationFixture(page, role);
  await page.goto(`/${role}/orders`);
  const bell = page.getByRole("button", { name: "Уведомления: 9 непрочитанных", exact: true });
  await bell.focus(); await page.keyboard.press("Enter");
  const popover = page.getByRole("group", { name: "Последние уведомления" });
  await expect(popover).toBeVisible(); expect(state.writes).toHaveLength(0);
  await expect(popover.getByRole("article")).toHaveCount(7);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ animations: "disabled", path: `../../output/playwright/orders-ux/bell-${role}-${width}.png`, fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.keyboard.press("Escape"); await expect(popover).toBeHidden(); await expect(bell).toBeFocused();
  await bell.click(); await page.getByRole("heading", { name: "Заказы", exact: true }).click(); await expect(popover).toBeHidden();
  await bell.click();
  await popover.getByRole("button", { name: "Прочитано: Клиника сообщила о переводе", exact: true }).click();
  await expect(page.getByRole("button", { name: "Уведомления: 8 непрочитанных", exact: true })).toBeVisible();
  await popover.getByRole("link", { name: "Все уведомления →" }).click();
  await expect(page).toHaveURL(new RegExp(`/${role}/notifications$`));
  await expect(page.getByRole("region", { name: "История уведомлений" }).getByRole("article")).toHaveCount(9);
  await page.getByRole("tab", { name: "Непрочитанные (8)", exact: true }).click();
  await expect(page.getByRole("region", { name: "История уведомлений" }).getByRole("article")).toHaveCount(8);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ animations: "disabled", path: `../../output/playwright/orders-ux/history-${role}-${width}.png`, fullPage: true });
  await page.getByRole("button", { name: "Прочитать все", exact: true }).click();
  await expect(page.getByText("Непрочитанных уведомлений нет", { exact: true })).toBeVisible();
  expect(state.writes.at(-1)).toEqual({ before: "2026-10-05T18:00:00.000Z" });
});

for (const width of [1440, 390]) test(`orders-ux list and terminal detail ${width}`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 950 }); await ordersNotificationFixture(page, "supplier");
  const id = "55555555-5555-4555-8555-555555555555";
  const item = { id: sessionId, quantity: "10", acceptedQuantity: "10", unitPriceMinor: "350000", totalPriceMinor: "3500000", currency: "KZT", offer: { productVariant: { product: { canonicalName: "Нитриловые перчатки M" } } } };
  const order = { id, orderNumber: "SO-1048", version: 1, supplierOrganizationId: organizationId, buyerOrganizationId: cityId, buyer: { displayName: "Демо-клиника" }, status: "AWAITING_PAYMENT", paymentStatus: "UNPAID", currency: "KZT", subtotalAmountMinor: "3500000", createdAt: "2026-10-05T10:00:00Z", items: [item], shipments: [] };
  const queries: string[] = [];
  await page.route("**/api/workspaces/supplier/orders*", route => { queries.push(new URL(route.request().url()).searchParams.get("group") ?? ""); return route.fulfill({ json: { items: [{ ...order, itemCount: 1, paymentReviewPending: true, partiallyPaid: true, nextAction: "Проверить перевод" }], nextCursor: null } }); });
  const workflow = { order, version: 1, status: "AWAITING_PAYMENT", paymentStatus: "UNPAID", invoiceDocumentId: sessionId, claims: [{ id: cityId, documentId: cityId, status: "PENDING", amountMinor: "3500000", currency: "KZT", paidAt: "2026-10-05T12:00:00Z" }], events: [], paymentSummary: { confirmedAmountMinor: "0", remainingAmountMinor: "3500000", overpaidAmountMinor: "0" }, paymentReviewConfigured: true };
  await agreedPickup(page, order);
  await page.route(`**/api/supplier-orders/${id}/workflow`, route => route.fulfill({ json: workflow }));
  await page.goto("/supplier/orders"); await page.getByRole("button", { name: "Требуют действия", exact: true }).click();
  await expect.poll(() => queries.at(-1)).toBe("attention"); await expect(page).toHaveURL(/group=attention/);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath(`orders-${width}.png`), fullPage: true });
  await page.getByRole("link", { name: "SO-1048", exact: true }).click();
  const review = page.getByRole("button", { name: "Проверить перевод", exact: true });
  await review.click();
  const dialog = page.getByRole("dialog", { name: "Счёт и проверка перевода" });
  await expect(dialog).toBeVisible();
  await page.locator("summary").filter({ hasText: /^Проблема с переводом$/ }).click();
  await page.getByRole("textbox", { name: "Комментарий к проверке или спору по переводу 1", exact: true }).fill("Проверяем банк");
  await dialog.getByRole("button", { name: "Закрыть окно", exact: true }).click();
  await expect(review).toBeFocused();
  await review.click();
  await expect(page.getByRole("textbox", { name: "Комментарий к проверке или спору по переводу 1", exact: true })).toHaveValue("Проверяем банк");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath(`detail-${width}.png`), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  workflow.status = "CANCELLED"; order.status = "CANCELLED"; workflow.claims = []; await page.reload();
  await expect(page.getByRole("heading", { name: "Заказ отменён", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "История", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Оплата", exact: true }).click();
  await expect(page.getByText("Заказ закрыт. Оплата не требуется.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Подтвердить получение денег", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Выставить счёт", exact: true })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Этапы заказа" })).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath(`cancelled-${width}.png`), fullPage: true });
});

test("orders-ux notification recovery, filters and arrivals preserve reading position", async ({ page }) => {
  const state = await ordersNotificationFixture(page, "supplier");
  await page.goto("/supplier/notifications");
  const history = page.getByRole("region", { name: "История уведомлений" });
  await expect(history.getByRole("article")).toHaveCount(9);
  const newer = { ...state.rows[0], id: "99999999-9999-4999-8999-999999999999", title: "Новое событие во время чтения", createdAt: "2026-10-05T19:00:00.000Z" };
  state.rows.unshift(newer);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(history.getByRole("button", { name: "Есть новые уведомления — показать" })).toBeVisible();
  await expect(history.getByRole("heading", { name: newer.title })).toHaveCount(0);
  await history.getByRole("button", { name: "Есть новые уведомления — показать" }).click();
  await expect(history.getByRole("heading", { name: newer.title })).toBeVisible();
  state.setFailure(true); await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator('.dm-save-toast[role="alert"]')).toContainText("Сервис временно недоступен");
  await expect(history.getByRole("article")).toHaveCount(10);
  state.setFailure(false); await history.getByRole("button", { name: "Повторить", exact: true }).click();
  await expect(history.getByRole("button", { name: "Повторить", exact: true })).toHaveCount(0);
  await history.getByRole("combobox", { name: "Категория уведомлений" }).click();
  await page.getByRole("option", { name: "Документы", exact: true }).click();
  await expect(history.getByRole("article")).toHaveCount(1);
  expect(state.writes).toHaveLength(0);
});

for (const role of ["clinic", "supplier"] as const) for (const width of [1440, 390]) test(`orders-ux document deep link recovers from denied read without losing the archive ${role} ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  const state = await ordersNotificationFixture(page, role);
  state.rows[0].target = { type: "document", id: sessionId, label: "Открыть документ" };
  let denied = true;
  await page.route(`**/api/documents/archive/${sessionId}`, route => denied ? route.fulfill({ status: 403, json: { message: "Нет доступа" } }) : route.fulfill({ json: { id: sessionId, title: "Счёт из уведомления", documentNumber: "INVOICE-UX", kind: "INVOICE", status: "GENERATED", accountingStatus: "NOT_APPLICABLE", documentDate: "2026-10-05T10:00:00.000Z", amountMinor: "3500000", currency: "KZT", version: 1, participants: [], signatures: [], versions: [] } }));
  await page.goto(`/${role}/orders`);
  await page.getByRole("button", { name: "Уведомления: 9 непрочитанных", exact: true }).click();
  await page.getByRole("group", { name: "Последние уведомления" }).getByRole("link", { name: "Открыть документ", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${role}/documents\\?documentId=${sessionId}$`));
  await expect.poll(() => state.writes.length).toBe(1);
  const dialog = width === 390 ? page.getByRole("dialog") : page.getByRole("region", { name: "Карточка документа", exact: true });
  await expect(page.locator('.dm-save-toast[role="alert"]')).toContainText("Не удалось открыть документ");
  await page.screenshot({ path: info.outputPath("document-denied.png"), animations: "disabled" });
  denied = false;
  const retry = dialog.getByRole("button", { name: "Повторить загрузку документа" });
  await retry.focus(); await page.keyboard.press("Enter");
  await expect(dialog.getByRole("heading", { name: "Счёт из уведомления" })).toBeVisible();
  if (width === 390) await expect(dialog.getByRole("button", { name: "Закрыть документ", exact: true })).toBeFocused();
  else await expect(dialog).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await info.attach("document-recovery-computed-styles", {
    contentType: "application/json",
    body: JSON.stringify(await dialog.evaluate(element => {
      const style = getComputedStyle(element), focused = document.activeElement;
      const focusStyle = focused ? getComputedStyle(focused) : null;
      return { width: element.getBoundingClientRect().width, fontFamily: style.fontFamily, fontSize: style.fontSize,
        focusLabel: focused?.getAttribute("aria-label"), focusOutline: focusStyle?.outline, focusColor: focusStyle?.color };
    })),
  });
  await page.screenshot({ path: info.outputPath("document-recovered.png"), animations: "disabled" });
  await page.keyboard.press("Escape"); await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Документы", exact: true })).toBeVisible();
});
