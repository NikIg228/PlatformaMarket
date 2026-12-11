import { test, expect, type Page } from "@playwright/test";
import { productFixture, organizationId, id, noOverflow, choose } from "./supplier-products.fixture";
import invoice from "./order-invoice.fixture.json";
import type { OrderDiscrepancyView, OrderDiscrepancyCommand, PrepareResupplyDocumentInput, ResupplyDocumentView } from "@marketplace/schemas";
const orderId = invoice.orderId, shipmentId = id(160), itemId = id(161), date = "2026-10-15T12:00:00Z";
const lines = [{ shipmentItemId: itemId, orderItemId: invoice.lines[0].id, name: invoice.lines[0].name, uom: "шт.", sentQuantity: "10", recordedReceivedQuantity: "0", unitPriceMinor: "5800", taxSnapshot: {}, isGift: false }];
const source = { orderVersion: 1, shipmentVersion: 1, shipmentNumber: "PART-1", documentId: null, documentVersion: null, documentChecksum: null, documentSnapshot: null, sourceReceiptEventId: null, lines };
function stateFixture() { return { failRead: false, failure: 0, allowed: true, orderVersion: 1, received: "0", requests: [] as OrderDiscrepancyCommand[], rows: [] as OrderDiscrepancyView[] }; }
async function fixture(page: Page, buyer: boolean, state = stateFixture()) {
  await productFixture(page, buyer ? ["order.create", "order.approve", "order.view", "document.view"] : ["order.confirm", "order.view", "document.view"]);
  if (buyer) {
    await page.addInitScript(({ organizationId }) => sessionStorage.setItem("dentmarket:buyer-session", JSON.stringify({ capability: "BUYER", organizationId, sessionId: "22222222-2222-4222-8222-222222222222", accessToken: "discrepancy-ui-fixture", accessTokenExpiresAt: Date.now() + 3600000 })), { organizationId });
    await page.route("**/api/auth/workspace-context", route => route.fulfill({ json: { organizationId, organizationDisplayName: "Тестовая клиника", capabilities: ["BUYER"] } }));
    await page.route("**/api/catalog/cities", route => route.fulfill({ json: [{ id: id(90), nameRu: "Алматы" }] }));
    await page.route("**/api/organizations/current/profile", route => route.fulfill({ json: { organizationId, legalName: "Тестовая клиника", displayName: "Тестовая клиника", bin: "970000000001", version: 1, canEdit: true, complete: true,
      profile: { contactName: "Тестовый сотрудник", phone: "+77000000000", email: "fixture@example.invalid", legalAddress: { cityId: id(90), line1: "Тестовый адрес", postalCode: null }, deliveryAddress: { cityId: id(90), line1: "Тестовый адрес", postalCode: null } } } }));
  } else await page.route("**/api/auth/workspace-context", route => route.fulfill({ json: { organizationId, organizationDisplayName: "Тестовый поставщик", capabilities: ["SUPPLIER"] } }));
  await page.route(`**/api/supplier-orders/${orderId}/invoices`, route => route.fulfill({ json: { orderId, orderVersion: 1, currentDocumentId: null, canPrepare: false, issues: [], invoices: [] } }));
  await page.route(`**/api/supplier-orders/${orderId}/workflow`, route => {
    const orderStatus = state.received === "0" ? "SHIPPED" : "PARTIALLY_FULFILLED";
    return route.fulfill({ json: { orderId, version: state.orderVersion, status: orderStatus, paymentStatus: "PAID", invoiceDocumentId: null, claims: [], events: [], reductions: [], returns: [],
      order: { id: orderId, orderNumber: "DISCREPANCY-TEST", version: state.orderVersion, supplierOrganizationId: buyer ? id(104) : organizationId, buyerOrganizationId: buyer ? organizationId : id(104), status: orderStatus, paymentStatus: "PAID", currency: "KZT", subtotalAmountMinor: "58000", createdAt: date,
        shipments: [{ id: shipmentId, shipmentNumber: "PART-1", version: state.orderVersion, status: state.received === "0" ? "DISPATCHED" : "PARTIALLY_DELIVERED", method: "CARRIER", items: [{ id: itemId, supplierOrderItemId: invoice.lines[0].id, quantity: "10", deliveredQuantity: state.received }] }],
        items: [{ ...invoice.lines[0], quantity: "10", acceptedQuantity: "10", unitPriceMinor: "5800", totalPriceMinor: "58000", currency: "KZT", offerSnapshot: { pricing: { tax: invoice.lines[0].tax } }, offer: { productVariant: { product: { canonicalName: invoice.lines[0].name } } } }] } } });
  });
  await page.route(`**/api/supplier-orders/${orderId}/discrepancies`, route => {
    if (route.request().method() === "GET") return route.fulfill(state.failRead ? { status: 503, json: { message: "Расхождения временно недоступны" } } : { json: {
      orderId, orderVersion: state.orderVersion, party: buyer ? "BUYER" : "SUPPLIER", canWrite: state.allowed,
      shipments: [{ id: shipmentId, version: state.orderVersion, number: "PART-1", eligible: true, lines: lines.map(line => ({ ...line, recordedReceivedQuantity: state.received })), documents: [] }], discrepancies: state.rows.filter(row => buyer || row.status !== "DRAFT") } });
    const command = route.request().postDataJSON() as OrderDiscrepancyCommand; state.requests.push(command);
    if (state.failure) return route.fulfill({ status: state.failure, json: { message: state.failure === 409 ? "Данные изменились" : state.failure === 403 ? "Недостаточно прав для действия" : "Ответ сервера не получен" } });
    let row: OrderDiscrepancyView;
    if (command.action === "CREATE") {
      row = { id: id(180 + state.rows.length), shipmentId, version: 1, status: "DRAFT", previousDiscrepancyId: command.previousDiscrepancyId,
        statement: command.statement, source, resolution: null, resupply: null, createdAt: date, updatedAt: date, attachments: [], events: [] }; state.rows.push(row);
    } else {
      row = state.rows.find(r => r.id === command.discrepancyId)!; row.version++;
      if (command.action === "SAVE") row.statement = command.statement;
      if (command.action === "SUBMIT") row.status = "SUBMITTED";
      if (command.action === "RESPOND") { row.status = command.decision === "AGREE" ? "AGREED" : command.decision === "REJECT" ? "REJECTED" : "RESOLUTION_PROPOSED"; row.resolution = command.resolution; }
      if (command.action === "DECIDE") row.status = command.accepted ? "AGREED" : "REJECTED";
      if (command.action === "DISPATCH_RESUPPLY" && row.resupply) {
        row.resupply.canDispatch = false; row.resupply.shipment = { id: id(260), number: "RESUPPLY-2", status: "DISPATCHED", dispatchedAt: date,
          deliveredAt: null, carrierName: command.carrierName, trackingNumber: command.trackingNumber };
      }
    }
    row.events.push({ id: id(200 + state.requests.length), version: row.version, action: command.action, actorId: id(91), organizationId, createdAt: date, details: command });
    return route.fulfill({ status: 201, json: { orderId, discrepancyId: row.id, version: row.version, status: row.status, eventId: row.events.at(-1)!.id } });
  });
  await page.route(`**/api/supplier-orders/${orderId}/discrepancies/attachments`, route => route.fulfill({ status: 201, json: { id: id(240), name: "proof.png", mimeType: "image/png", sizeBytes: 50 } }));
  return state;
}
const dialog = (page: Page) => page.getByRole("dialog");

for (const width of [1440, 390]) test(`working resupply documents recovery, history and buyer view ${width}`, async ({ page }, info) => {
  const state = stateFixture();
  state.rows.push({ id: id(180), shipmentId, version: 4, status: "AGREED", previousDiscrepancyId: null,
    statement: { kind: "SHORTAGE", reason: "Получено восемь из десяти", requestedResolution: "RESUPPLY", attachmentIds: [], lines: [{ shipmentItemId: itemId, actualQuantity: "8", damagedQuantity: "0" }] },
    source, resolution: "RESUPPLY", createdAt: date, updatedAt: date, attachments: [], events: [],
    resupply: { canDispatch: false, issues: [], documentStatus: "INCOMPLETE", warehouseName: "Склад", recipientName: "Клиника", method: "CARRIER",
      shipment: { id: id(260), number: "RESUPPLY-2", status: "DELIVERED", dispatchedAt: date, deliveredAt: date, carrierName: null, trackingNumber: null },
      lines: [{ shipmentItemId: itemId, orderItemId: invoice.lines[0].id, name: invoice.lines[0].name, uom: "шт.", originalReceivedQuantity: "8", quantity: "2", deliveredQuantity: "2" }] } });
  const documents: ResupplyDocumentView[] = [], requests: PrepareResupplyDocumentInput[] = [];
  let failure = 0, failRead = false, isBuyer = false;
  const setup = async (buyer: boolean) => {
    isBuyer = buyer; await fixture(page, buyer, state);
    await page.route(`**/api/supplier-orders/${orderId}/discrepancies/${id(180)}/documents`, route => failRead
      ? route.fulfill({ status: 503, json: { message: "Документы временно недоступны" } })
      : route.fulfill({ json: { orderId, discrepancyId: id(180), party: isBuyer ? "BUYER" : "SUPPLIER", orderVersion: 1, shipmentVersion: 1, exceptionVersion: 4, resupplyVersion: 2,
        canPrepare: !isBuyer, canPrepareSettlement: !isBuyer, issues: [], settlementIssues: [], documents } }));
    await page.route(`**/api/supplier-orders/${orderId}/discrepancies/${id(180)}/documents/prepare`, route => {
      const input = route.request().postDataJSON() as PrepareResupplyDocumentInput; requests.push(input);
      if (failure) return route.fulfill({ status: failure, json: { message: failure === 409 ? "Данные изменились" : "Результат подготовки неизвестен" } });
      const row: ResupplyDocumentView = { documentId: id(300 + documents.length), version: documents.filter(d => d.snapshot.kind === input.kind).length + 1, status: "PREVIEW", checksum: "a".repeat(64),
        snapshot: { templateVersion: "PM_RESUPPLY_WORKING_DRAFT_V1", kind: input.kind, orderId, orderNumber: "DISCREPANCY-TEST", discrepancyId: id(180), exceptionVersion: 4,
          supplier: { id: organizationId, name: "Поставщик" }, buyer: { id: id(104), name: "Клиника" }, sourceShipmentId: shipmentId, sourceShipmentNumber: "PART-1",
          sourceDocumentId: null, sourceDocumentVersion: null, sourceDocumentChecksum: null, resupplyShipmentId: id(260), resupplyShipmentNumber: "RESUPPLY-2", resupplyVersion: 2,
          dispatchedAt: date, deliveredAt: date, carrierName: null, trackingNumber: null, reason: "Получено восемь из десяти", number: "RD-TEST", version: 1, preparedAt: date,
          preparedBy: { id: id(91), name: "Сотрудник поставщика" }, lines: [{ orderItemId: invoice.lines[0].id, name: invoice.lines[0].name, uom: "шт.", originalQuantity: "10", originalReceivedQuantity: "8", resupplyQuantity: "2", receivedQuantity: "2" }] } };
      row.snapshot.version = row.version; documents.push(row); return route.fulfill({ status: 201, json: row });
    });
    await page.route(`**/api/supplier-orders/${orderId}/discrepancies/${id(180)}/documents/*/download`, route => route.fulfill({ json: { fileName: "working-draft.pdf", mimeType: "application/pdf", contentBase64: Buffer.from("%PDF fixture").toString("base64") } }));
  };
  await setup(false); await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 }); await visit(page, false);
  failRead = true; await page.getByRole("button", { name: /Открыть заявление/ }).click();
  const panel = page.getByRole("region", { name: "Рабочие документы допоставки" });
  await expect(panel).toContainText("Документы временно недоступны"); failRead = false;
  await panel.getByRole("button", { name: "Повторить загрузку документов" }).click();
  await expect(panel).toContainText("Рабочих документов пока нет");
  const transfer = panel.getByRole("button", { name: "Подготовить черновик допоставки", exact: true });
  await transfer.scrollIntoViewIfNeeded();
  expect(await transfer.evaluate(e => { const s = getComputedStyle(e); return { font: s.fontFamily, size: s.fontSize, height: s.minHeight, radius: s.borderRadius }; }))
    .toMatchObject({ font: expect.stringContaining("Manrope"), size: "14px", radius: "8px" });
  failure = 503; await transfer.focus(); await page.keyboard.press("Enter");
  await expect(transfer).toBeDisabled(); failure = 0;
  await panel.getByRole("button", { name: "Повторить подготовку черновика" }).click();
  expect(requests[0]).toEqual(requests[1]);
  await expect(page.getByText("Рабочий черновик сохранён. Подписи отсутствуют.", { exact: true })).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Документ допоставки · редакция 1", exact: true })).toHaveCount(1);
  const settlement = panel.getByRole("button", { name: "Подготовить черновик урегулирования", exact: true });
  failure = 409; await settlement.click(); await expect(settlement).toBeDisabled(); failure = 0;
  await panel.getByRole("button", { name: "Сверить данные документов" }).click();
  await panel.getByRole("button", { name: "Данные документов проверены" }).click(); await settlement.click();
  await expect(panel.getByRole("table", { name: "Количества рабочего документа" })).toContainText("10");
  await panel.getByRole("heading", { name: "Рабочие документы допоставки", exact: true }).scrollIntoViewIfNeeded();
  await noOverflow(page); await page.screenshot({ path: info.outputPath(`working-documents-supplier-${width}.png`), animations: "disabled" });
  await setup(true); await visit(page); await page.getByRole("button", { name: /Открыть заявление/ }).click();
  await expect(panel.getByRole("button", { name: /Подготовить черновик/ })).toHaveCount(0);
  await panel.getByRole("button", { name: "Показать урегулирование недостачи · редакция 1", exact: true }).click();
  await expect(panel).toContainText("Подписи отсутствуют. Сумма заказа сохраняется.");
  const download = page.waitForEvent("download"); await panel.getByRole("button", { name: "Скачать PDF · урегулирование недостачи · редакция 1", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("working-draft.pdf");
  await panel.getByRole("heading", { name: "Рабочие документы допоставки", exact: true }).scrollIntoViewIfNeeded();
  await noOverflow(page); await page.screenshot({ path: info.outputPath(`working-documents-buyer-${width}.png`), animations: "disabled" });
  await expect(panel.getByRole("button", { name: "Скачать PDF · урегулирование недостачи · редакция 1", exact: true })).toBeFocused();
  await page.keyboard.press("Escape"); await expect(page.getByRole("button", { name: /Открыть заявление/ })).toBeFocused();
});
async function visit(page: Page, buyer = true) { await page.goto(`/${buyer ? "clinic" : "supplier"}/orders/${orderId}`); await page.getByRole("tab", { name: "Отгрузки", exact: true }).click(); }
test("a new discrepancy waits for the recorded receipt before prefilling quantities", async ({ page }) => {
  const state = await fixture(page, true);
  let releaseRead!: () => void;
  const pendingRead = new Promise<void>(resolve => { releaseRead = resolve; });
  await page.route(`**/api/supplier-orders/${orderId}/discrepancies`, async route => {
    if (route.request().method() === "GET" && state.orderVersion === 2) await pendingRead;
    await route.fallback();
  });
  await page.route(`**/api/supplier-orders/${orderId}/workflow`, async route => {
    if (route.request().method() !== "POST") return route.fallback();
    expect(route.request().postDataJSON()).toMatchObject({ action: "RECEIVE_SHIPMENT", items: [{ shipmentItemId: itemId, deliveredQuantity: "8" }] });
    state.received = "8";
    state.orderVersion = 2;
    await route.fulfill({ status: 201, json: { orderId, version: 2, status: "PARTIALLY_FULFILLED", paymentStatus: "PAID", eventId: id(262) } });
  });
  await visit(page);
  const report = page.getByRole("button", { name: "Сообщить о расхождении · PART-1", exact: true });
  await expect(report).toBeEnabled();
  const shipment = page.locator(`#shipment-${shipmentId}`);
  await shipment.getByRole("textbox").fill("8");
  try {
    await shipment.getByRole("button", { name: /^Подтвердить (фактическое )?получение$/ }).click();
    await expect(shipment.getByRole("textbox", { name: /ранее получено 8/ })).toBeVisible();
    await expect(report).toBeDisabled();
    await expect(dialog(page)).toHaveCount(0);
  } finally {
    releaseRead();
  }
  await expect(report).toBeEnabled();
  await report.press("Enter");
  await expect(dialog(page).getByRole("textbox", { name: "Фактически получено — позиция 1" })).toHaveValue("8");
});
for (const buyer of [true, false]) for (const width of [1440, 390]) test(`public operator recommendation remains separate from party resolution ${buyer ? "clinic" : "supplier"} ${width}`, async ({ page }, info) => {
  const state = stateFixture();
  state.rows.push({ id: id(180), shipmentId, version: 2, status: "SUBMITTED", previousDiscrepancyId: null,
    statement: { kind: "SHORTAGE", reason: "Получено восемь из десяти", requestedResolution: "RESUPPLY", attachmentIds: [], lines: [{ shipmentItemId: itemId, actualQuantity: "8", damagedQuantity: "0" }] },
    source, resolution: null, resupply: null, createdAt: date, updatedAt: date, attachments: [],
    events: [{ id: id(250), version: 2, action: "OPERATOR_REVIEW", actorId: id(251), organizationId: id(252), createdAt: date,
      details: { reason: "Оператор проверил исходное заявление и количества", nextStep: "Поставщику согласовать довоз двух единиц", reviewedExceptionVersion: 1 } }] });
  await fixture(page, buyer, state); await page.setViewportSize({ width, height: 1000 }); await visit(page, buyer);
  await page.getByRole("button", { name: "Открыть заявление · PART-1 · редакция 2", exact: true }).click();
  const panel = dialog(page);
  await expect(panel.getByText(/Рекомендация оператора для клиники и поставщика/)).toBeVisible();
  await expect(panel.getByText("Оператор проверил исходное заявление и количества", { exact: true })).toBeVisible();
  await expect(panel.getByText("Следующий шаг: Поставщику согласовать довоз двух единиц", { exact: true })).toBeVisible();
  await expect(panel.getByText("Оператор рассмотрел эту редакцию. Рекомендация не закрывает расхождение и не заменяет решение или подпись сторон.", { exact: true })).toBeVisible();
  await expect(panel.getByText(/Ожидает ответа поставщика/)).toBeVisible();
  if (!buyer) await expect(panel.getByRole("button", { name: "Отправить ответ", exact: true })).toBeEnabled();
  await panel.getByText("Следующий шаг: Поставщику согласовать довоз двух единиц", { exact: true }).scrollIntoViewIfNeeded();
  await noOverflow(page); await page.screenshot({ path: info.outputPath(`public-review-${buyer ? "clinic" : "supplier"}-${width}.png`), animations: "disabled" });
  expect(state.requests).toHaveLength(0); expect(state.rows[0].status).toBe("SUBMITTED");
  await page.keyboard.press("Escape"); await expect(page.getByRole("button", { name: "Открыть заявление · PART-1 · редакция 2", exact: true })).toBeFocused();
});
async function createDraft(page: Page) {
  await page.getByRole("button", { name: "Сообщить о расхождении · PART-1", exact: true }).click();
  await dialog(page).getByRole("textbox", { name: "Фактически получено — позиция 1", exact: true }).fill("8");
  await dialog(page).getByRole("textbox", { name: "Причина и описание", exact: true }).fill("Получено 8 вместо 10, упаковка целая");
  await dialog(page).getByRole("button", { name: "Сохранить черновик", exact: true }).click();
}
for (const width of [1440, 390]) test(`quantity validation explains errors and preserves draft ${width}`, async ({ page }, info) => {
  const state = await fixture(page, true);
  await page.route("**/api/auth/personal-current", route => route.fulfill({ json: null }));
  await page.setViewportSize({ width, height: 1000 });
  await visit(page);
  await page.getByRole("button", { name: "Сообщить о расхождении · PART-1", exact: true }).click();
  const form = dialog(page), actual = form.getByRole("textbox", { name: /Фактически получено/ }), damaged = form.getByRole("textbox", { name: /Из них повреждено/ });
  const reason = form.getByRole("textbox", { name: "Причина и описание", exact: true });
  const save = form.getByRole("button", { name: "Сохранить черновик", exact: true });
  await reason.fill("Проверка количества при получении");
  await actual.fill("1"); await damaged.fill("-1");
  await save.focus(); await page.keyboard.press("Enter");
  await expect(damaged).toHaveAttribute("aria-invalid", "true"); await expect(damaged).toBeFocused();
  await expect(damaged).toHaveAccessibleDescription(/без ведущих нулей/);
  expect(state.requests).toHaveLength(0);
  await damaged.fill("0"); await actual.fill("01"); await save.click();
  await expect(actual).toHaveAttribute("aria-invalid", "true"); await expect(actual).toBeFocused();
  await expect(actual).toHaveAccessibleDescription(/до 6 знаков/);
  await expect(reason).toHaveValue("Проверка количества при получении");
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath(`quantity-error-${width}.png`), animations: "disabled" });
  const styles = await actual.evaluate(e => { const s = getComputedStyle(e.closest(".dm-input")!); return { height: s.height, radius: s.borderRadius, font: s.fontFamily, size: s.fontSize }; });
  expect(styles).toMatchObject({ height: "44px", radius: "8px", font: expect.stringContaining("Manrope"), size: "14px" });
  for (const invalid of ["", "1.0000001", "1000000000000"]) {
    await actual.fill(invalid); await save.click(); await expect(actual).toHaveAttribute("aria-invalid", "true");
    expect(state.requests).toHaveLength(0);
  }
  await actual.fill("1,5"); await damaged.fill("0,25");
  await save.focus(); await page.keyboard.press("Enter");
  await expect.poll(() => state.requests.length).toBe(1);
  expect(state.requests[0]).toMatchObject({ action: "CREATE", statement: { lines: [{ shipmentItemId: itemId, actualQuantity: "1.5", damagedQuantity: "0.25" }] } });
  await expect(form.getByRole("button", { name: "Отправить расхождение", exact: true })).toBeVisible();
  await page.keyboard.press("Escape"); await expect(dialog(page)).toHaveCount(0);
});
for (const width of [1440, 390]) test(`clinic draft recovery, immutable submission and explicit conflict review ${width}`, async ({ page }, info) => {
  const state = await fixture(page, true); state.failRead = true;
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 }); await visit(page);
  await expect(page.getByText("Расхождения временно недоступны", { exact: true })).toBeVisible(); state.failRead = false;
  await page.getByRole("button", { name: "Повторить загрузку расхождений" }).click();
  await expect(page.getByText("Заявлений о расхождениях пока нет.")).toBeVisible(); state.failure = 503;
  await createDraft(page); await expect(dialog(page).getByText("Ответ сервера не получен", { exact: true })).toBeVisible();
  await expect(dialog(page).getByRole("textbox", { name: "Причина и описание", exact: true })).toHaveValue("Получено 8 вместо 10, упаковка целая");
  state.failure = 0; await dialog(page).getByRole("button", { name: "Повторить действие", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "Отправить расхождение", exact: true })).toBeVisible(); expect(state.requests[0]).toEqual(state.requests[1]);
  await page.keyboard.press("Escape"); await page.reload(); await page.getByRole("tab", { name: "Отгрузки", exact: true }).click();
  await page.getByRole("button", { name: /Открыть заявление/ }).click();
  await expect(dialog(page)).toContainText("Получено 8 вместо 10");
  state.failure = 409; await dialog(page).getByRole("button", { name: "Отправить расхождение", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "Отправить расхождение", exact: true })).toBeDisabled();
  state.failure = 0; await dialog(page).getByRole("button", { name: "Обновить данные расхождения", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Данные проверены, продолжить", exact: true }).click();
  const submit = dialog(page).getByRole("button", { name: "Отправить расхождение", exact: true });
  const styles = await submit.evaluate(e => { const s = getComputedStyle(e); return { font: s.fontFamily, size: s.fontSize, height: s.height, radius: s.borderRadius }; });
  expect(styles).toMatchObject({ font: expect.stringContaining("Manrope"), size: "14px", height: "44px", radius: "8px" });
  await submit.focus(); await page.keyboard.press("Enter");
  await expect(dialog(page)).toContainText("Ожидает ответа поставщика"); await expect(dialog(page).getByRole("button", { name: "Редактировать черновик" })).toHaveCount(0);
  await noOverflow(page); await page.screenshot({ path: info.outputPath(`discrepancy-submitted-${width}.png`), animations: "disabled" });
  await page.keyboard.press("Escape"); await expect(page.getByRole("button", { name: /Открыть заявление/ })).toBeFocused();
});
test("supplier counterproposal, clinic decision, rejection and linked revision", async ({ page }, info) => {
  const state = await fixture(page, true); await visit(page); await createDraft(page);
  await dialog(page).getByRole("button", { name: "Отправить расхождение", exact: true }).click();
  await fixture(page, false, state); await visit(page, false); await page.getByRole("button", { name: /Открыть заявление/ }).click();
  await choose(page, "Ответ", "Предложить другой вариант"); await choose(page, "Встречное решение", "Уменьшение обязательства");
  await dialog(page).getByRole("textbox", { name: "Причина ответа", exact: true }).fill("Предлагаем уменьшить обязательство на 2 единицы");
  await dialog(page).getByRole("button", { name: "Отправить ответ", exact: true }).click();
  await expect(dialog(page)).toContainText("Ожидает решения клиники");
  await page.screenshot({ path: info.outputPath("discrepancy-counterproposal.png"), animations: "disabled" });
  await fixture(page, true, state); await visit(page); await page.getByRole("button", { name: /Открыть заявление/ }).click();
  await dialog(page).getByRole("textbox", { name: "Причина ответа", exact: true }).fill("Согласны с уменьшением обязательства");
  await dialog(page).getByRole("button", { name: "Отправить ответ", exact: true }).click();
  await expect(dialog(page)).toContainText("Решение согласовано — требуется исполнение"); await expect(dialog(page)).toContainText("Клиника согласна");
  await page.keyboard.press("Escape"); await createDraft(page); await dialog(page).getByRole("button", { name: "Отправить расхождение", exact: true }).click();
  await fixture(page, false, state); await visit(page, false); await page.getByRole("button", { name: /Открыть заявление/ }).last().click();
  await choose(page, "Ответ", "Отклонить"); await dialog(page).getByRole("textbox", { name: "Причина ответа", exact: true }).fill("Нужны уточнения по второй партии");
  await dialog(page).getByRole("button", { name: "Отправить ответ", exact: true }).click();
  await fixture(page, true, state); await visit(page); await page.getByRole("button", { name: /Открыть заявление/ }).last().click();
  await dialog(page).getByRole("button", { name: "Создать связанную редакцию", exact: true }).click();
  await dialog(page).getByRole("textbox", { name: "Причина и описание", exact: true }).fill("Уточнено по результатам сверки");
  await dialog(page).getByRole("button", { name: "Сохранить черновик", exact: true }).click();
  expect(state.rows[2].previousDiscrepancyId).toBe(state.rows[1].id);
});
test("write denial preserves input and server capabilities disable controls", async ({ page }) => {
  const state = await fixture(page, true); await visit(page); state.failure = 403; await createDraft(page);
  await expect(dialog(page).getByRole("textbox", { name: "Причина и описание", exact: true })).toHaveValue("Получено 8 вместо 10, упаковка целая");
  await expect(dialog(page).getByText("Недостаточно прав для действия", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape"); state.allowed = false; await page.getByRole("button", { name: "Повторить загрузку расхождений" }).click();
  await expect(page.getByRole("button", { name: "Сообщить о расхождении · PART-1", exact: true })).toBeDisabled();
});

for (const width of [1440, 390]) test(`agreed resupply dispatch recovery and buyer receipt ${width}`, async ({ page }, info) => {
  const state = stateFixture();
  const claim: OrderDiscrepancyView = { id: id(180), shipmentId, version: 3, status: "AGREED", previousDiscrepancyId: null,
    statement: { kind: "SHORTAGE", reason: "Получено восемь из десяти", requestedResolution: "RESUPPLY", attachmentIds: [], lines: [{ shipmentItemId: itemId, actualQuantity: "8", damagedQuantity: "0" }] },
    source: { ...source, lines: lines.map(line => ({ ...line, recordedReceivedQuantity: "8" })) }, resolution: "RESUPPLY", createdAt: date, updatedAt: date, attachments: [], events: [],
    resupply: { canDispatch: true, issues: [], documentStatus: "INCOMPLETE", warehouseName: "Основной склад", recipientName: "Тестовая клиника", method: "CARRIER", shipment: null,
      lines: [{ shipmentItemId: itemId, orderItemId: invoice.lines[0].id, name: invoice.lines[0].name, uom: "шт.", originalReceivedQuantity: "8", quantity: "2", deliveredQuantity: "0" }] } };
  state.rows.push(claim); let received = false;
  const workflow = async (buyer: boolean) => page.route(`**/api/supplier-orders/${orderId}/workflow`, route => {
    const extra = claim.resupply!.shipment;
    if (route.request().method() === "POST") {
      const input = route.request().postDataJSON(); expect(input.action).toBe("RECEIVE_SHIPMENT"); expect(input.shipmentId).toBe(id(260));
      expect(input.items).toEqual([{ shipmentItemId: id(261), deliveredQuantity: "2" }]); received = true;
      extra!.status = "DELIVERED"; extra!.deliveredAt = date; claim.resupply!.lines[0].deliveredQuantity = "2";
      return route.fulfill({ status: 201, json: { orderId, version: 2, status: "DELIVERED", paymentStatus: "PAID", eventId: id(262) } });
    }
    const status = received ? "DELIVERED" : "PARTIALLY_FULFILLED";
    return route.fulfill({ json: { orderId, version: received ? 2 : 1, status, paymentStatus: "PAID", invoiceDocumentId: null, claims: [], reductions: [], returns: [],
      events: received ? [{ id: id(262), action: "RECEIVE_SHIPMENT", actorId: id(91), organizationId, createdAt: date, details: { shipmentId: id(260) } }] : [],
      order: { id: orderId, orderNumber: "DISCREPANCY-TEST", version: 1, supplierOrganizationId: buyer ? id(104) : organizationId, buyerOrganizationId: buyer ? organizationId : id(104), status, paymentStatus: "PAID", currency: "KZT", subtotalAmountMinor: "58000", createdAt: date,
        shipments: [{ id: shipmentId, shipmentNumber: "PART-1", version: 1, status: "PARTIALLY_DELIVERED", method: "CARRIER", items: [{ id: itemId, supplierOrderItemId: invoice.lines[0].id, quantity: "10", deliveredQuantity: "8", resupplyQuantity: extra ? "2" : "0" }] },
          ...(extra ? [{ id: extra.id, shipmentNumber: extra.number, version: 1, status: extra.status, method: "CARRIER", resupplyDiscrepancyId: claim.id, resupplySourceShipmentId: shipmentId,
            carrierName: extra.carrierName, trackingNumber: extra.trackingNumber, items: [{ id: id(261), supplierOrderItemId: invoice.lines[0].id, quantity: "2", deliveredQuantity: received ? "2" : "0", resupplyQuantity: "0" }] }] : [])],
        items: [{ ...invoice.lines[0], quantity: "10", acceptedQuantity: "10", unitPriceMinor: "5800", totalPriceMinor: "58000", currency: "KZT", offerSnapshot: { pricing: { tax: invoice.lines[0].tax } }, offer: { productVariant: { product: { canonicalName: invoice.lines[0].name } } } }] } } });
  });
  await fixture(page, false, state); await workflow(false);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 }); await visit(page, false);
  await page.getByRole("button", { name: /Открыть заявление/ }).click();
  const send = dialog(page).getByRole("button", { name: "Подтвердить отправку допоставки", exact: true });
  await send.click(); await expect(dialog(page).getByText("Укажите новый трек-номер", { exact: true })).toBeVisible();
  await dialog(page).getByRole("textbox", { name: "Перевозчик допоставки", exact: true }).fill("Новый перевозчик");
  await dialog(page).getByRole("textbox", { name: "Трек-номер допоставки", exact: true }).fill("RESUPPLY-TRACK");
  await dialog(page).getByRole("checkbox", { name: /Недостающий товар отправлен/ }).check();
  await send.scrollIntoViewIfNeeded();
  expect(await send.evaluate(element => { const s = getComputedStyle(element); return { height: s.height, radius: s.borderRadius, font: s.fontFamily }; })).toMatchObject({ height: "44px", radius: "8px", font: expect.stringContaining("Manrope") });
  await page.screenshot({ path: info.outputPath(`resupply-confirm-${width}.png`), animations: "disabled" });
  state.failure = 503; await send.focus(); await page.keyboard.press("Enter");
  const retry = dialog(page).getByRole("button", { name: "Повторить действие", exact: true });
  await expect(retry).toBeEnabled();
  await expect(dialog(page).getByRole("region", { name: "Исполнение допоставки" })).toHaveCount(1);
  await expect(dialog(page).getByRole("region", { name: "Рабочие документы допоставки" })).toHaveCount(1);
  const tracking = dialog(page).getByRole("textbox", { name: "Трек-номер допоставки", exact: true });
  await expect(tracking).toHaveValue("RESUPPLY-TRACK");
  await expect(tracking).toBeDisabled();
  state.failure = 0; await retry.click();
  await expect(dialog(page)).toContainText("Допоставка RESUPPLY-2"); expect(state.requests[0]).toEqual(state.requests[1]);
  await expect(dialog(page).getByText("Документы не закрыты", { exact: true })).toBeVisible();
  await fixture(page, true, state); await workflow(true); await visit(page);
  await expect(page.locator(`#shipment-${shipmentId}`)).toContainText("принято 8, в допоставке 2");
  await expect(page.locator(`#shipment-${shipmentId}`).getByRole("button", { name: "Подтвердить получение", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /Открыть заявление/ }).click();
  await dialog(page).getByRole("button", { name: "Перейти к допоставке", exact: true }).click();
  const replacement = page.locator(`#shipment-${id(260)}`);
  await expect(replacement).toBeFocused();
  await replacement.getByRole("textbox").fill("2"); await replacement.getByRole("button", { name: "Подтвердить получение", exact: true }).click();
  await expect(replacement).toContainText("Получено по допоставке: 2");
  await page.getByRole("button", { name: /Открыть заявление/ }).click();
  await expect(dialog(page)).toContainText("Допоставка получена — документы не закрыты");
  await expect(dialog(page)).toContainText("клиника подтвердила фактическое получение");
  await noOverflow(page); await page.screenshot({ path: info.outputPath(`resupply-received-${width}.png`), animations: "disabled" });
});
