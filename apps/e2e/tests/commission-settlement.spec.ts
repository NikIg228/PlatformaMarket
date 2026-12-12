import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { applyCommissionCreditSchema, commissionCreditApplicationSchema, commissionPackageListSchema, commissionPackageViewSchema, type CommissionSettlement } from "@marketplace/schemas";
import ExcelJS from "exceljs";
import { PDFDocument } from "pdf-lib";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("П35: банковские поступления, зачёт, выгрузка Excel и отказ повторно провести платёж по другому счёту", async ({ page, request }, info) => {
  test.setTimeout(180_000);
  const fixture = await offerPromotionFixture();
  const { db, key, buyer, supplier, operator, main } = fixture;
  const local = new Date(Date.now() + 5 * 3_600_000);
  const earlierMonth = (offset: number) => new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - offset, 1)).toISOString().slice(0, 7);
  const month = earlierMonth(3);
  const returnMonth = earlierMonth(2);
  const targetMonth = earlierMonth(1);
  const currentMonth = local.toISOString().slice(0, 7);
  const priorReceiptAt = new Date(`${month}-12T10:00:00+05:00`);
  const root = "/commission-packages";

  const api = async (actor: typeof supplier, path: string, data?: unknown, status = data === undefined ? 200 : 201) => {
    const headers = { authorization: `Bearer ${actor.accessToken}` };
    const response = data === undefined ? await request.get(`/api${path}`, { headers }) : await request.post(`/api${path}`, { headers, data });
    const body = await response.text();
    expect(response.status(), `${path}: ${body}`).toBe(status);
    return body ? JSON.parse(body) : null;
  };

  const amount = (item: Locator, field: string) => item.getByText(field, { exact: true }).locator("xpath=following-sibling::dd[1]");
  const money = (text: string) => new RegExp(`^${text.replace(" ", "\\s")},00\\s*₸$`);
  const operatorUrl = `${root}/operator?supplierId=${supplier.organizationId}&month=${month}`;
  const settlement = async (actor: typeof supplier, path: string, id: string): Promise<CommissionSettlement> => {
    const response = commissionPackageListSchema.parse(await api(actor, path));
    const item = response.settlements.find(entry => entry.packageId === id);
    expect(item, "сверка по исходному счёту").toBeDefined();
    return item!;
  };
  async function issueCommissionInvoice(period: string, commissionMinor: bigint, label: string) {
    const amountMinor = (commissionMinor * 10n).toString();
    const cart = await db.cart.create({ data: { buyerOrganizationId: buyer.organizationId, createdById: buyer.userId, status: "CHECKED_OUT" } });
    await db.supplierOrder.create({ data: {
      orderNumber: `P35-${label}-${key.slice(0, 12)}`, status: "DELIVERED", paymentStatus: "PAID", subtotalAmountMinor: amountMinor, currency: "KZT", commerceDataset: "TEST",
      supplier: { connect: { id: supplier.organizationId } }, buyer: { connect: { id: buyer.organizationId } },
      checkout: { create: { cartId: cart.id, buyerOrganizationId: buyer.organizationId, totalAmountMinor: amountMinor,
        currency: "KZT", status: "COMPLETED", idempotencyKey: randomUUID(), pricingSnapshot: {} } },
      metricEvents: { create: { sourceKey: `p35:${label}:${key}`, kind: "RECEIVED", occurredAt: new Date(`${period}-12T10:00:00+05:00`),
        goodsAmountMinor: amountMinor, commissionAmountMinor: commissionMinor.toString() } },
    } });
    return commissionPackageViewSchema.parse(await api(operator, `${root}/operator/publish`, { supplierId: supplier.organizationId, month: period }));
  }

  try {
    await db.organization.updateMany({ where: { id: { in: [supplier.organizationId, operator.organizationId] } }, data: { commerceDataset: "TEST" } });
    for (const [actor, codes] of [[operator, ["payment.reconcile"]], [supplier, ["document.upload", "payment.transfer.confirm"]]] as const) {
      const role = await db.role.findFirstOrThrow({ where: { organizationId: actor.organizationId } });
      const permissions = await db.permission.findMany({ where: { code: { in: [...codes] } } });
      expect(permissions).toHaveLength(codes.length);
      await db.rolePermission.createMany({ skipDuplicates: true, data: permissions.map(permission => ({ roleId: role.id, permissionId: permission.id })) });
    }

    // Start from a delivered, paid test order in last month's ledger. The new
    // return then goes through the real bilateral workflow and fact recorder.
    const offer = await db.supplierOffer.findUniqueOrThrow({ where: { id: main.id } });
    const warehouse = await db.warehouse.findFirstOrThrow({ where: { supplierOrganizationId: supplier.organizationId } });
    const cart = await db.cart.create({ data: { buyerOrganizationId: buyer.organizationId, createdById: buyer.userId } });
    const cartItem = await db.cartItem.create({ data: {
      cartId: cart.id, offerId: offer.id, quantity: 10, unitPriceMinor: "1000000", totalPriceMinor: "10000000",
      currency: "KZT", priceSource: "MANUAL", pricingSnapshot: {},
    } });
    const order = await db.supplierOrder.create({ data: {
      orderNumber: `P35-${key.slice(0, 12)}`, status: "DELIVERED", paymentStatus: "PAID", subtotalAmountMinor: "10000000", currency: "KZT", commerceDataset: "TEST",
      supplier: { connect: { id: supplier.organizationId } }, buyer: { connect: { id: buyer.organizationId } },
      checkout: { create: { cartId: cart.id, buyerOrganizationId: buyer.organizationId, totalAmountMinor: "10000000",
        currency: "KZT", status: "COMPLETED", idempotencyKey: key, pricingSnapshot: {} } },
      items: { create: { cartItemId: cartItem.id, offerId: offer.id, warehouseId: warehouse.id, productVariantId: offer.productVariantId, status: "CONFIRMED",
        quantity: 10, acceptedQuantity: 10, unitPriceMinor: "1000000", totalPriceMinor: "10000000", currency: "KZT", offerSnapshot: {}, inventorySnapshot: {} } },
    }, include: { items: true } });
    const item = order.items[0]!;
    await db.shipment.create({ data: {
      supplierOrderId: order.id, warehouseId: warehouse.id, shipmentNumber: `SHIP-${key}`, method: "PICKUP", status: "DELIVERED", pickup: true,
      dispatchedAt: priorReceiptAt, deliveredAt: priorReceiptAt, recipientName: "Тестовая клиника",
      items: { create: { supplierOrderItemId: item.id, quantity: 10, deliveredQuantity: 10 } },
    } });
    await db.orderTransferClaim.create({ data: {
      supplierOrderId: order.id, invoiceDocumentId: randomUUID(), amountMinor: "10000000", receivedAmountMinor: "10000000",
      currency: "KZT", paidAt: priorReceiptAt, confirmedAt: priorReceiptAt, status: "CONFIRMED", comment: "Синтетическая оплата товара",
    } });
    await db.commerceMetricEvent.create({ data: {
      supplierOrderId: order.id, sourceKey: `p35-received:${key}`, kind: "RECEIVED", occurredAt: priorReceiptAt,
      goodsAmountMinor: "10000000", commissionAmountMinor: "1000000",
    } });

    const original = await api(operator, `${root}/operator/publish`, { supplierId: supplier.organizationId, month });
    const invoicePath = `/api${root}/${original.id}/documents/INVOICE`;
    const invoice = await request.get(invoicePath, { headers: { authorization: `Bearer ${supplier.accessToken}` } });
    expect(invoice.status()).toBe(200);
    const originalChecksum = createHash("sha256").update(await invoice.body()).digest("hex");
    expect(originalChecksum).toBe(original.documents.find((document: { kind: string }) => document.kind === "INVOICE").sha256);
    await api(buyer, root, undefined, 403);
    await api(supplier, operatorUrl, undefined, 403);
    await api(supplier, `${root}?supplierId=${buyer.organizationId}`, undefined, 403);

    const operatorPage = await page.context().newPage();
    await operatorPage.addInitScript(actor => sessionStorage.setItem("dentmarket_admin_session", JSON.stringify({
      ...actor, user: { id: actor.userId, displayName: "Оператор П35" }, expiresAt: actor.accessTokenExpiresAt,
    })), operator);
    await page.addInitScript(actor => sessionStorage.setItem("dentmarket:supplier-session", JSON.stringify(actor)), supplier);
    await Promise.all([operatorPage.goto("/admin?section=analytics"), page.goto(`/supplier/analytics#commission-${original.id}`)]);
    const operatorSection = operatorPage.getByRole("region", { name: "Месячные комплекты комиссии" });
    await expect(operatorSection).toBeVisible();
    await operatorSection.getByLabel("ID поставщика").fill(supplier.organizationId);
    await operatorSection.getByLabel("Расчётный месяц").fill(month);
    const reloadOperator = () => operatorSection.getByRole("button", { name: "Найти комплекты" }).click();
    const reloadSupplier = () => page.getByRole("button", { name: "Обновить комплекты" }).click();
    await reloadOperator();
    const operatorItem = operatorSection.locator(`#commission-${original.id}`);
    const supplierItem = page.locator(`#commission-${original.id}`);
    const views = [operatorItem, supplierItem];

    async function confirmPayment(invoice: Locator, reference: string, value: string, receivedAt = new Date().toISOString()) {
      await invoice.getByLabel("Номер операции банка").fill(reference);
      await invoice.getByLabel("Сумма, ₸").fill(value);
      const time = new Date(Date.parse(receivedAt) + 5 * 3_600_000).toISOString().slice(0, 19);
      // Chromium normalizes zero seconds out of datetime-local values.
      const inputTime = time.endsWith(":00") ? time.slice(0, 16) : time;
      await invoice.getByLabel("Поступление по времени Казахстана").fill(inputTime);
      await invoice.getByRole("button", { name: "Подтвердить поступление" }).click();
      return new Date(`${time}+05:00`).toISOString();
    }

    const firstRef = `${key}-p35-one`;
    const firstAt = await confirmPayment(operatorItem, firstRef, "6000");
    await expect(amount(operatorItem, "Осталось оплатить")).toHaveText(money("4 000"));
    await reloadSupplier();
    for (const view of views) {
      await expect(amount(view, "Подтверждено по банку")).toHaveText(money("6 000"));
      await expect(amount(view, "Осталось оплатить")).toHaveText(money("4 000"));
    }
    const redo = { bankReference: firstRef, amountMinor: "600000", receivedAt: firstAt };
    const bankPath = `${root}/operator/${original.id}/bank-receipts`;
    await api(operator, bankPath, redo);
    await api(operator, bankPath, { ...redo, amountMinor: "610000" }, 409);
    const partial = await settlement(supplier, root, original.id);
    expect(partial).toMatchObject({ confirmedPayments: [{ amountMinor: "600000" }], debtMinor: "400000", returnCreditMinor: "0" });
    expect(await settlement(operator, operatorUrl, original.id)).toEqual(partial);

    await confirmPayment(operatorItem, `${key}-p35-two`, "4000");
    await expect(operatorItem.getByText("Оплачен", { exact: true })).toBeVisible();
    await reloadSupplier();
    for (const view of views) {
      await expect(view.getByText("Оплачен", { exact: true })).toBeVisible();
      await expect(amount(view, "Подтверждено по банку")).toHaveText(money("10 000"));
      await expect(amount(view, "Осталось оплатить")).toHaveText(money("0"));
      await view.getByText("Подтверждённые поступления по счёту").click();
      await expect(view.getByRole("listitem").filter({ hasText: /6\s000,00/ })).toBeVisible();
      await expect(view.getByRole("listitem").filter({ hasText: /4\s000,00/ })).toBeVisible();
    }

    const workflow = `/supplier-orders/${order.id}/workflow`;
    const command = async (actor: typeof supplier, action: string, fields: object) => ({ action, ...fields,
      expectedVersion: (await api(actor, workflow)).version, idempotencyKey: randomUUID(),
    });
    const step = async (actor: typeof supplier, action: string, fields: object, status = 201) =>
      api(actor, workflow, await command(actor, action, fields), status);
    await step(buyer, "REQUEST_RETURN", { kind: "GOODS", reason: "Полный тестовый возврат спустя месяц",
      items: [{ orderItemId: item.id, quantity: "10", condition: "Упаковка целая" }],
    });
    const claim = await db.orderManualReturn.findFirstOrThrow({ where: { supplierOrderId: order.id } });
    await step(supplier, "DECIDE_RETURN", { returnId: claim.id, accepted: true, reason: "Подтверждён полный возврат" });
    await step(buyer, "SEND_RETURN_GOODS", { returnId: claim.id });
    expect((await settlement(supplier, root, original.id)).returnCreditMinor).toBe("0");
    const receipt = await command(supplier, "RECEIVE_RETURN_GOODS", { returnId: claim.id });
    const [firstResult, repeatedResult] = await Promise.all([api(supplier, workflow, receipt), api(supplier, workflow, receipt)]);
    expect(repeatedResult).toEqual(firstResult);
    await step(supplier, "RECEIVE_RETURN_GOODS", { returnId: claim.id }, 409);

    const events = await db.commerceMetricEvent.findMany({ where: { supplierOrderId: order.id, kind: "RETURNED" } });
    expect(events).toHaveLength(1);
    expect(events[0]!.commissionAmountMinor.toFixed(0)).toBe("-1000000");
    expect(new Date(+events[0]!.occurredAt + 5 * 3_600_000).toISOString().slice(0, 7)).toBe(currentMonth);
    const reconciled = await settlement(supplier, root, original.id);
    expect(reconciled).toMatchObject({
      confirmedPayments: [{ amountMinor: "600000" }, { amountMinor: "400000" }],
      accruedAfterReturnsMinor: "0", debtMinor: "0", returnCreditMinor: "1000000", unallocatedPaymentMinor: "0",
      lateReturns: [{ id: events[0]!.id, orderNumber: order.orderNumber, amountMinor: "1000000" }],
    });
    expect(await settlement(operator, operatorUrl, original.id)).toEqual(reconciled);

    const proof = await PDFDocument.create();
    proof.addPage().drawText("Synthetic buyer refund, P35");
    const refundDocument = await api(supplier, "/documents/upload", { ownerOrganizationId: supplier.organizationId, supplierOrderId: order.id,
      kind: "PAYMENT_PROOF", format: "PDF", title: "Тестовая квитанция возврата товара", documentNumber: randomUUID(),
      fileName: "p35-buyer-refund.pdf", contentBase64: Buffer.from(await proof.save()).toString("base64"), amountMinor: "10000000", currency: "KZT",
      requiredSignatureCount: 0,
    });
    await step(supplier, "SEND_MANUAL_REFUND", { returnId: claim.id, documentId: refundDocument.id });
    await step(buyer, "RECEIVE_MANUAL_REFUND", { returnId: claim.id });
    expect((await db.orderManualReturn.findUniqueOrThrow({ where: { id: claim.id } })).status).toBe("REFUND_RECEIVED");
    expect(await settlement(supplier, root, original.id)).toEqual(reconciled);

    await Promise.all([reloadOperator(), reloadSupplier()]);
    for (const view of views) {
      await expect(amount(view, "Начислено за месяц")).toHaveText(money("10 000"));
      await expect(amount(view, "Комиссия с учётом поздних возвратов")).toHaveText(money("0"));
      await expect(amount(view, "Подтверждено по банку")).toHaveText(money("10 000"));
      await expect(amount(view, "Кредитовый остаток")).toHaveText(money("10 000"));
      await view.getByText("Корректировки по поздним возвратам").click();
      await expect(view.getByRole("listitem").filter({ hasText: order.orderNumber })).toContainText(/−10\s000,00/);
    }
    const archival = await request.get(invoicePath, { headers: { authorization: `Bearer ${supplier.accessToken}` } });
    expect(archival.status()).toBe(200);
    expect(createHash("sha256").update(await archival.body()).digest("hex")).toBe(originalChecksum);
    expect(await db.commissionBankReceipt.count({ where: { revisionId: original.id } })).toBe(2);

    await operatorItem.screenshot({ path: info.outputPath("operator-credit.png") });
    await supplierItem.screenshot({ path: info.outputPath("supplier-credit.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await supplierItem.getByText("Подтверждённые поступления по счёту").focus();
    await expect(supplierItem.getByText("Подтверждённые поступления по счёту")).toBeFocused();
    expect(await supplierItem.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);

    // Model the elapsed time between the confirmed return and the next closed invoice.
    await db.commerceMetricEvent.update({ where: { id: events[0]!.id }, data: { occurredAt: new Date(`${returnMonth}-12T10:00:00+05:00`) } });
    const target = await issueCommissionInvoice(targetMonth, 1_200_000n, "CREDIT");
    expect(target).toMatchObject({ invoiceMinor: "1200000", confirmedMinor: "0", outstandingMinor: "1200000" });
    const secondMonth = earlierMonth(4);
    const second = await issueCommissionInvoice(secondMonth, 500_000n, "SECOND");
    expect(second).toMatchObject({ invoiceMinor: "500000", confirmedMinor: "0", outstandingMinor: "500000" });
    const creditPath = `${root}/operator/${target.id}/credit-applications`;
    const exportPath = `${root}/${target.id}/settlement.xlsx`;
    const payload = { sourcePackageId: original.id, amountMinor: "1000000" };
    await api(operator, creditPath, { ...payload, amountMinor: "0", idempotencyKey: randomUUID() }, 400);
    await api(buyer, creditPath, { ...payload, idempotencyKey: randomUUID() }, 403);
    await api(supplier, creditPath, { ...payload, idempotencyKey: randomUUID() }, 403);
    const outsider = await offerPromotionFixture();
    try {
      await outsider.db.organization.updateMany({
        where: { id: { in: [outsider.operator.organizationId, outsider.supplier.organizationId] } }, data: { commerceDataset: "TEST" },
      });
      const role = await outsider.db.role.findFirstOrThrow({ where: { organizationId: outsider.operator.organizationId } });
      const permission = await outsider.db.permission.findUniqueOrThrow({ where: { code: "payment.reconcile" } });
      await outsider.db.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
      await api(outsider.operator, creditPath, { ...payload, idempotencyKey: randomUUID() }, 404);
      await api(outsider.supplier, exportPath, undefined, 404);
      await api(outsider.operator, `${exportPath}?scope=operator`, undefined, 404);
    } finally { await outsider.dispose(); }
    await api(supplier, `${exportPath}?scope=operator`, undefined, 403);
    await api(buyer, exportPath, undefined, 403);
    await api(operator, creditPath, { ...payload, amountMinor: "1000001", idempotencyKey: randomUUID() }, 409);
    await api(operator, `${root}/operator/${original.id}/credit-applications`,
      { sourcePackageId: target.id, amountMinor: "1", idempotencyKey: randomUUID() }, 409);
    const fault = `p35_audit_${key.replaceAll("-", "")}`;
    await db.$executeRawUnsafe(`ALTER TABLE "AuditLog" ADD CONSTRAINT "${fault}"
      CHECK (NOT ("action" = 'commission.credit.applied' AND "entityId"::text = '${target.id}')) NOT VALID`);
    try {
      await api(operator, creditPath, { ...payload, idempotencyKey: randomUUID() }, 500);
    } finally {
      await db.$executeRawUnsafe(`ALTER TABLE "AuditLog" DROP CONSTRAINT "${fault}"`);
    }
    expect(await db.commissionCreditApplication.count({ where: { targetPackageId: target.id } })).toBe(0);
    await operatorSection.getByLabel("Расчётный месяц").fill("");
    await Promise.all([reloadOperator(), reloadSupplier()]);
    const operatorTarget = operatorSection.locator(`#commission-${target.id}`);
    const supplierTarget = page.locator(`#commission-${target.id}`);
    const sourceControl = operatorTarget.getByLabel("Счёт с кредитовым остатком");
    await sourceControl.focus();
    await expect(sourceControl).toBeFocused();
    await sourceControl.selectOption(original.id);
    await operatorTarget.getByLabel("Сумма зачёта, ₸").fill("10000");
    const submitCredit = operatorTarget.getByRole("button", { name: "Зачесть кредит" });

    let originalCommand: ReturnType<typeof applyCommissionCreditSchema.parse> | undefined;
    let firstHttpStatus: number | undefined;
    await operatorPage.route(`**/api${creditPath}`, async route => {
      originalCommand = applyCommissionCreditSchema.parse(route.request().postDataJSON());
      const response = await route.fetch();
      firstHttpStatus = response.status();
      await route.abort();
    }, { times: 1 });

    // Force both independent submissions to contend for the same source row.
    const sourcePeriod = await db.commissionPeriod.findUniqueOrThrow({ where: { supplierOrganizationId_month: { supplierOrganizationId: supplier.organizationId, month } } });
    let started!: () => void;
    let release!: () => void;
    const locked = new Promise<void>(resolve => { started = resolve; });
    const untilRelease = new Promise<void>(resolve => { release = resolve; });
    const hold = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "CommissionPeriod" WHERE id = ${sourcePeriod.id}::uuid FOR UPDATE`;
      started();
      await untilRelease;
    }, { timeout: 25_000 });
    const blocked = async () => (await db.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database()
        AND wait_event_type = 'Lock' AND query LIKE '%SELECT id FROM "CommissionPeriod"%'
    `)[0]!.count;
    let competing: ReturnType<typeof request.post> | undefined;
    try {
      await Promise.race([locked, hold]);
      await submitCredit.click();
      await expect.poll(blocked).toBeGreaterThanOrEqual(1);
      competing = request.post(`/api${creditPath}`, { headers: { authorization: `Bearer ${operator.accessToken}` },
        data: { ...payload, idempotencyKey: randomUUID() },
      });
      await expect.poll(blocked).toBeGreaterThanOrEqual(2);
    } finally {
      release();
      await hold;
    }
    expect((await competing!)?.status()).toBe(409);
    await expect(operatorSection.getByRole("alert")).toBeVisible();
    expect(firstHttpStatus).toBe(201);
    expect(originalCommand).toMatchObject(payload);
    const [retryRequest] = await Promise.all([
      operatorPage.waitForRequest(result => result.url().endsWith(creditPath) && result.method() === "POST"),
      submitCredit.click(),
    ]);
    expect(retryRequest.postDataJSON()).toEqual(originalCommand);
    await expect(amount(operatorTarget, "Осталось оплатить")).toHaveText(money("2 000"));
    const repeated = commissionCreditApplicationSchema.parse(await api(operator, creditPath, originalCommand!));
    expect(repeated).toMatchObject({ ...payload, id: originalCommand!.idempotencyKey, targetPackageId: target.id });
    await api(operator, creditPath, { ...originalCommand, amountMinor: "900000" }, 409);
    await api(operator, creditPath, { ...payload, idempotencyKey: randomUUID() }, 409);
    await api(operator, `${root}/operator/${target.id}/correct`, { expectedRevision: 1, reason: "Требуется бухгалтерская сверка" }, 409);
    await expect(operatorTarget.getByText("Исправление комплекта после зачёта требует отдельной сверки.")).toBeVisible();
    await expect(operatorTarget.getByRole("button", { name: "Выпустить исправление" })).toHaveCount(0);
    await reloadSupplier();
    for (const view of [operatorTarget, supplierTarget]) {
      await expect(amount(view, "Зачтено из кредитового остатка")).toHaveText(money("10 000"));
      await expect(amount(view, "Осталось оплатить")).toHaveText(money("2 000"));
      await expect(amount(view, "Подтверждено по банку")).toHaveText(money("0"));
      await expect(view.getByText("Частично погашен", { exact: true })).toBeVisible();
    }
    for (const view of views) {
      await expect(amount(view, "Кредитовый остаток")).toHaveText(money("0"));
      await expect(amount(view, "Использовано из кредитового остатка")).toHaveText(money("10 000"));
    }
    const filtered = await settlement(operator, `${root}/operator?supplierId=${supplier.organizationId}&month=${targetMonth}`, target.id);
    expect(filtered).toMatchObject({ appliedCreditMinor: "1000000", debtMinor: "200000", confirmedPayments: [] });
    const filteredPackages = commissionPackageListSchema.parse(await api(operator, `${root}/operator?supplierId=${supplier.organizationId}&month=${targetMonth}`));
    expect(filteredPackages.packages[0]).toMatchObject({ status: "PARTIALLY_SETTLED", confirmedMinor: "0", outstandingMinor: "200000" });
    expect(await settlement(supplier, root, target.id)).toEqual(filtered);
    expect(await settlement(operator, operatorUrl, original.id)).toMatchObject({
      confirmedPayments: reconciled.confirmedPayments, returnCreditMinor: "0", usedReturnCreditMinor: "1000000",
    });
    expect(await db.commissionCreditApplication.count({ where: { targetPackageId: target.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { entityId: target.id, action: "commission.credit.applied" } })).toBe(1);
    expect(await db.commissionBankReceipt.count({ where: { revisionId: target.id } })).toBe(0);
    expect(await db.commissionBankReceipt.count({ where: { revisionId: original.id } })).toBe(2);
    const archiveAfterCredit = await request.get(invoicePath, { headers: { authorization: `Bearer ${supplier.accessToken}` } });
    expect(archiveAfterCredit.status()).toBe(200);
    expect(createHash("sha256").update(await archiveAfterCredit.body()).digest("hex")).toBe(originalChecksum);
    expect(await supplierTarget.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await supplierTarget.screenshot({ path: info.outputPath("supplier-credit-applied.png") });
    await operatorTarget.screenshot({ path: info.outputPath("operator-credit-applied.png") });

    const overpaymentReference = `${key}-p35-overpayment`;
    const overpaymentTime = await confirmPayment(operatorTarget, overpaymentReference, "3000");
    expect(Date.parse(overpaymentTime)).toBeGreaterThanOrEqual(Date.parse(second.availableAt));
    await expect(amount(operatorTarget, "Нераспределённое поступление")).toHaveText(money("1 000"));
    const bankReceiptPath = `${root}/operator/${target.id}/bank-receipts`;
    const overpayment = { bankReference: overpaymentReference, amountMinor: "300000", receivedAt: overpaymentTime };
    const [repeat, concurrentRepeat] = await Promise.all([
      api(operator, bankReceiptPath, overpayment),
      api(operator, bankReceiptPath, overpayment),
    ]);
    expect(concurrentRepeat).toEqual(repeat);
    expect(repeat).toMatchObject({ status: "SETTLED", confirmedMinor: "300000", outstandingMinor: "0" });
    await api(operator, bankReceiptPath, { ...overpayment, amountMinor: "310000" }, 409);

    const targetOperatorUrl = `${root}/operator?supplierId=${supplier.organizationId}&month=${targetMonth}`;
    const balances = await settlement(operator, targetOperatorUrl, target.id);
    expect(balances).toMatchObject({
      appliedCreditMinor: "1000000", debtMinor: "0", returnCreditMinor: "0", unallocatedPaymentMinor: "100000",
      confirmedPayments: [{ amountMinor: "300000", receivedAt: overpaymentTime }],
    });
    expect(await settlement(supplier, root, target.id)).toEqual(balances);
    expect(await settlement(operator, operatorUrl, original.id)).toMatchObject({
      confirmedPayments: reconciled.confirmedPayments, returnCreditMinor: "0", usedReturnCreditMinor: "1000000",
    });
    expect(await db.commissionBankReceipt.count({ where: { revisionId: target.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { entityId: target.id, action: "commission.payment.confirmed" } })).toBe(1);
    expect(await db.commissionCreditApplication.count({ where: { targetPackageId: target.id } })).toBe(1);

    await Promise.all([reloadOperator(), reloadSupplier()]);
    for (const view of [operatorTarget, supplierTarget]) {
      await expect(view.getByText("Счёт погашен", { exact: true })).toBeVisible();
      await expect(amount(view, "Подтверждено по банку")).toHaveText(money("3 000"));
      await expect(amount(view, "Зачтено из кредитового остатка")).toHaveText(money("10 000"));
      await expect(amount(view, "Осталось оплатить")).toHaveText(money("0"));
      await expect(amount(view, "Кредитовый остаток")).toHaveText(money("0"));
      await expect(amount(view, "Нераспределённое поступление")).toHaveText(money("1 000"));
      await view.getByText("Подтверждённые поступления по счёту").click();
      await expect(view.getByRole("listitem").filter({ hasText: /3\s000,00/ })).toHaveCount(1);
    }
    await supplierTarget.screenshot({ path: info.outputPath("supplier-overpayment.png") });
    await operatorTarget.screenshot({ path: info.outputPath("operator-overpayment.png") });

    const exported = await request.get(`/api${exportPath}`, { headers: { authorization: `Bearer ${supplier.accessToken}` } });
    expect(exported.status()).toBe(200);
    expect(exported.headers()["content-type"]).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(exported.headers()["cache-control"]).toContain("no-store");
    const fileName = `settlement-${target.invoiceNumber}.xlsx`;
    async function downloadWorkbook(screen: Page, panel: Locator, artifact: string, keyboard = false) {
      const button = panel.getByRole("button", { name: "Скачать сверку Excel" });
      if (keyboard) {
        await button.focus();
        await expect(button).toBeFocused();
      }
      const [download] = await Promise.all([screen.waitForEvent("download"), keyboard ? button.press("Enter") : button.click()]);
      expect(download.suggestedFilename()).toBe(fileName);
      const path = info.outputPath(artifact);
      await download.saveAs(path);
      const workbook = new ExcelJS.Workbook();
      const bytes = await readFile(path);
      await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
      return workbook.worksheets.map(sheet => {
        const rows: ExcelJS.CellValue[][] = [];
        sheet.eachRow(row => rows.push(Array.from({ length: sheet.columnCount }, (_, index) => row.getCell(index + 1).value)));
        return { name: sheet.name, rows };
      });
    }
    const fromSupplier = await downloadWorkbook(page, supplierTarget, "supplier-settlement.xlsx", true);
    const fromOperator = await downloadWorkbook(operatorPage, operatorTarget, "operator-settlement.xlsx");
    expect(fromOperator).toEqual(fromSupplier);
    expect(await downloadWorkbook(page, supplierTarget, "supplier-settlement-repeat.xlsx")).toEqual(fromSupplier);
    expect(await downloadWorkbook(operatorPage, operatorTarget, "operator-settlement-repeat.xlsx")).toEqual(fromSupplier);
    expect(fromSupplier.map(sheet => sheet.name)).toEqual(["Сверка", "Поступления", "Поздние возвраты"]);
    const totals = Object.fromEntries(fromSupplier[0]!.rows.map(([label, value]) => [String(label), value]));
    expect(totals).toMatchObject({
      "Счёт": target.invoiceNumber, "Расчётный месяц": targetMonth, "Часовой пояс периода": target.timezone, "Валюта": "KZT",
      "Сумма счёта": 12000, "Начислено за месяц": 12000, "Зачтено из кредитового остатка": 10000,
      "Подтверждено по банку": 3000, "Осталось оплатить": 0, "Кредитовый остаток": 0, "Нераспределённое поступление": 1000,
    });
    expect(fromSupplier[1]!.rows).toHaveLength(2);
    expect(fromSupplier[1]!.rows[1]).toEqual([balances.confirmedPayments[0]!.id, overpaymentTime, 3000]);
    expect(fromSupplier[2]!.rows).toHaveLength(1);
    expect(await db.commissionBankReceipt.count({ where: { revisionId: target.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { entityId: target.id, action: "commission.payment.confirmed" } })).toBe(1);
    expect(await supplierTarget.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);

    await Promise.all([reloadOperator(), reloadSupplier()]);
    const operatorSecond = operatorSection.locator(`#commission-${second.id}`);
    const supplierSecond = page.locator(`#commission-${second.id}`);
    const secondBankPath = `${root}/operator/${second.id}/bank-receipts`;
    const conflict = operatorSection.getByRole("alert");
    for (let attempt = 0; attempt < 2; attempt++) {
      const [response] = await Promise.all([
        operatorPage.waitForResponse(result => result.url().endsWith(secondBankPath) && result.request().method() === "POST"),
        confirmPayment(operatorSecond, overpaymentReference, "3000", overpaymentTime),
      ]);
      expect(response.status()).toBe(409);
      expect(response.request().postDataJSON()).toEqual(overpayment);
      await expect(conflict).toHaveText("Банковская операция уже учтена с другими данными");
    }
    await conflict.screenshot({ path: info.outputPath("operator-bank-reference-conflict.png") });
    await Promise.all([reloadOperator(), reloadSupplier()]);
    for (const view of [operatorTarget, supplierTarget]) {
      await expect(amount(view, "Осталось оплатить")).toHaveText(money("0"));
      await expect(amount(view, "Подтверждено по банку")).toHaveText(money("3 000"));
      await expect(amount(view, "Нераспределённое поступление")).toHaveText(money("1 000"));
      const history = view.getByText("Подтверждённые поступления по счёту");
      if (await history.evaluate(element => !element.closest("details")?.open)) await history.click();
      await expect(view.getByRole("listitem").filter({ hasText: /3\s000,00/ })).toHaveCount(1);
    }
    for (const view of [operatorSecond, supplierSecond]) {
      await expect(amount(view, "Осталось оплатить")).toHaveText(money("5 000"));
      await expect(amount(view, "Подтверждено по банку")).toHaveText(money("0"));
      await expect(view.getByText("Подтверждённые поступления по счёту")).toHaveCount(0);
    }
    const secondOperatorUrl = `${root}/operator?supplierId=${supplier.organizationId}&month=${secondMonth}`;
    expect(await settlement(operator, targetOperatorUrl, target.id)).toEqual(balances);
    expect(await settlement(supplier, root, target.id)).toEqual(balances);
    const secondBalance = await settlement(operator, secondOperatorUrl, second.id);
    expect(secondBalance).toMatchObject({ debtMinor: "500000", confirmedPayments: [], unallocatedPaymentMinor: "0" });
    expect(await settlement(supplier, root, second.id)).toEqual(secondBalance);
    const periodReceipts = await db.commissionBankReceipt.findMany({
      where: { revisionId: { in: [target.id, second.id] } }, select: { revisionId: true, bankReference: true, amountMinor: true },
    });
    expect(periodReceipts.map(receipt => ({ ...receipt, amountMinor: receipt.amountMinor.toFixed(0) }))).toEqual([
      { revisionId: target.id, bankReference: overpaymentReference.toUpperCase(), amountMinor: "300000" },
    ]);
    expect(await db.auditLog.count({ where: { entityId: second.id, action: "commission.payment.confirmed" } })).toBe(0);
    await operatorSecond.screenshot({ path: info.outputPath("operator-second-invoice.png") });
    await supplierSecond.screenshot({ path: info.outputPath("supplier-second-invoice.png") });
    console.log(`${order.orderNumber}: receipt 3000 KZT kept on ${target.invoiceNumber} (unallocated 1000), duplicate rejected twice on ${second.invoiceNumber} (debt 5000)`);

    const third = await issueCommissionInvoice(earlierMonth(5), 700_000n, "RACE");
    const otherOperatorPage = await page.context().newPage();
    try {
      await otherOperatorPage.addInitScript(actor => sessionStorage.setItem("dentmarket_admin_session", JSON.stringify({
        ...actor, user: { id: actor.userId, displayName: "Оператор П35" }, expiresAt: actor.accessTokenExpiresAt,
      })), operator);
      await otherOperatorPage.goto("/admin?section=analytics");
      const otherSection = otherOperatorPage.getByRole("region", { name: "Месячные комплекты комиссии" });
      await otherSection.getByLabel("ID поставщика").fill(supplier.organizationId);
      await otherSection.getByRole("button", { name: "Найти комплекты" }).click();
      const operatorThird = otherSection.locator(`#commission-${third.id}`);
      const supplierThird = page.locator(`#commission-${third.id}`);
      const thirdBankPath = `${root}/operator/${third.id}/bank-receipts`;
      const reference = `${key}-p35-race`;
      const time = new Date(Math.ceil(Date.parse(third.availableAt) / 1_000) * 1_000).toISOString();
      const raceInput = { bankReference: reference, amountMinor: "300000", receivedAt: time };
      const pendingWriterCount = async () => (await db.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM pg_locks
        WHERE relation = '"CommissionBankReceipt"'::regclass AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND mode = 'RowExclusiveLock' AND NOT granted
      `)[0]!.count;

      let locked!: () => void;
      let release!: () => void;
      const ready = new Promise<void>(resolve => { locked = resolve; });
      const untilRelease = new Promise<void>(resolve => { release = resolve; });
      // Allow both balance reads to complete, then release both competing INSERTs.
      const holdInserts = db.$transaction(async tx => {
        await tx.$executeRaw`LOCK TABLE "CommissionBankReceipt" IN SHARE MODE`;
        locked();
        await untilRelease;
      }, { timeout: 25_000 });
      const watchPayment = (screen: Page, path: string) =>
        screen.waitForResponse(response => response.url().endsWith(path) && response.request().method() === "POST");
      const screens = [
        { invoice: second, page: operatorPage, panel: operatorSecond, supplier: supplierSecond, alert: conflict, path: secondBankPath, debt: "5 000", reducedDebt: "2 000" },
        { invoice: third, page: otherOperatorPage, panel: operatorThird, supplier: supplierThird, alert: otherSection.getByRole("alert"), path: thirdBankPath, debt: "7 000", reducedDebt: "4 000" },
      ];
      const pendingResponses = Promise.allSettled(screens.map(screen => watchPayment(screen.page, screen.path)));
      try {
        await Promise.race([ready, holdInserts]);
        await Promise.all(screens.map(({ panel }) => confirmPayment(panel, reference, "3000", time)));
        await expect.poll(pendingWriterCount).toBe(2);
      } finally {
        release();
        await holdInserts;
      }
      const results = (await pendingResponses).map(response => {
        if (response.status === "rejected") throw response.reason;
        expect(response.value.request().postDataJSON()).toEqual(raceInput);
        return response.value.status();
      });
      expect([...results].sort()).toEqual([201, 409]);
      const winner = screens[results.indexOf(201)]!;
      const loser = screens[results.indexOf(409)]!;
      await expect(loser.alert).toHaveText("Банковская операция уже учтена с другими данными");
      await loser.alert.screenshot({ path: info.outputPath("operator-bank-reference-race.png") });
      await api(operator, winner.path, raceInput);
      await api(operator, loser.path, raceInput, 409);
      await reloadSupplier();
      for (const screen of screens) {
        for (const view of [screen.panel, screen.supplier]) {
          await expect(amount(view, "Подтверждено по банку")).toHaveText(money(screen === winner ? "3 000" : "0"));
          await expect(amount(view, "Осталось оплатить")).toHaveText(money(screen === winner ? screen.reducedDebt : screen.debt));
        }
      }
      const receipts = await db.commissionBankReceipt.findMany({ where: { revisionId: { in: [second.id, third.id] } } });
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ revisionId: winner.invoice.id, bankReference: reference.toUpperCase() });
      expect(receipts[0]!.amountMinor.toFixed(0)).toBe("300000");
      const audits = await db.auditLog.findMany({ where: { action: "commission.payment.confirmed", entityId: { in: [second.id, third.id] } } });
      expect(audits.map(audit => audit.entityId)).toEqual([winner.invoice.id]);
      console.log(`${order.orderNumber}: simultaneous receipt kept on ${winner.invoice.invoiceNumber}, rejected on ${loser.invoice.invoiceNumber}`);
    } finally {
      await otherOperatorPage.close();
    }

    const mixed = await issueCommissionInvoice(returnMonth, 1_200_000n, "MIXED");
    expect(mixed).toMatchObject({ invoiceMinor: "200000" });
    const review = await settlement(operator, operatorUrl, original.id);
    expect(review).toMatchObject({
      accruedAfterReturnsMinor: null, debtMinor: null, returnCreditMinor: null,
      usedReturnCreditMinor: "1000000", confirmedPayments: reconciled.confirmedPayments, lateReturns: [],
    });
    expect(await settlement(supplier, root, original.id)).toEqual(review);
    const denied = await api(operator, creditPath, { sourcePackageId: original.id, amountMinor: "1", idempotencyKey: randomUUID() }, 409);
    expect(denied.message).toBe("Кредитовый остаток требует сверки или относится к более позднему периоду");
    await api(operator, `${root}/operator/${original.id}/correct`, { expectedRevision: 1, reason: "Требуется сверка смешанного месяца" }, 409);
    await Promise.all([reloadOperator(), reloadSupplier()]);
    for (const view of views) {
      await expect(amount(view, "Комиссия с учётом поздних возвратов")).toHaveText("Требуется сверка");
      await expect(amount(view, "Осталось оплатить")).toHaveText("Требуется сверка");
      await expect(amount(view, "Подтверждено по банку")).toHaveText(money("10 000"));
      await expect(amount(view, "Использовано из кредитового остатка")).toHaveText(money("10 000"));
    }
    await expect(operatorItem.getByText("Исправление комплекта после зачёта требует отдельной сверки.")).toBeVisible();
    await expect(operatorItem.getByRole("button", { name: "Выпустить исправление" })).toHaveCount(0);
    expect(await settlement(operator, targetOperatorUrl, target.id)).toEqual(balances);
    expect(await settlement(supplier, root, target.id)).toEqual(balances);
    expect(await db.commissionCreditApplication.count({ where: { sourcePackageId: original.id } })).toBe(1);
    expect(await db.commissionPackageRevision.count({ where: { periodId: sourcePeriod.id } })).toBe(1);
    const archivedAfterReview = await request.get(invoicePath, { headers: { authorization: `Bearer ${supplier.accessToken}` } });
    expect(archivedAfterReview.status()).toBe(200);
    expect(createHash("sha256").update(await archivedAfterReview.body()).digest("hex")).toBe(originalChecksum);
    console.log(`${order.orderNumber}: mixed return month moved source to review, preserving the original PDF, receipts and one credit application`);
  } finally {
    const periods = { supplierOrganizationId: supplier.organizationId };
    const revisions = await db.commissionPackageRevision.findMany({ where: { period: periods }, select: { id: true, notificationId: true } });
    await db.commissionCreditApplication.deleteMany({ where: { target: { period: periods } } });
    await db.commissionBankReceipt.deleteMany({ where: { period: periods } });
    await db.commissionPackageFile.deleteMany({ where: { revisionId: { in: revisions.map(revision => revision.id) } } });
    await db.commissionPackageRevision.deleteMany({ where: { period: periods } });
    await db.commissionPeriod.deleteMany({ where: periods });
    await db.notification.deleteMany({ where: { id: { in: revisions.map(revision => revision.notificationId) } } });
    const orderWhere = { supplierOrder: { supplierOrganizationId: supplier.organizationId } };
    await db.orderManualReturn.deleteMany({ where: orderWhere });
    await db.orderTransferClaim.deleteMany({ where: orderWhere });
    await db.document.deleteMany({ where: orderWhere });
    await db.uploadAsset.deleteMany({ where: { organizationId: supplier.organizationId } });
    await db.shipment.deleteMany({ where: orderWhere });
    await fixture.dispose();
  }
});
