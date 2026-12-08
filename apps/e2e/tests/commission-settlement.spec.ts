import { createHash, randomUUID } from "node:crypto";
import { expect, test, type Locator } from "@playwright/test";
import { commissionPackageListSchema, type CommissionSettlement } from "@marketplace/schemas";
import { PDFDocument } from "pdf-lib";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("П35: два поступления и кредит после подтверждённого возврата в следующем месяце", async ({ page, request }, info) => {
  test.setTimeout(180_000);
  const fixture = await offerPromotionFixture();
  const { db, key, buyer, supplier, operator, main } = fixture;
  const local = new Date(Date.now() + 5 * 3_600_000);
  const month = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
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

    async function confirmPayment(reference: string, value: string) {
      await operatorItem.getByLabel("Номер операции банка").fill(reference);
      await operatorItem.getByLabel("Сумма, ₸").fill(value);
      const time = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 19);
      await operatorItem.getByLabel("Поступление по времени Казахстана").fill(time);
      await operatorItem.getByRole("button", { name: "Подтвердить поступление" }).click();
      return new Date(`${time}+05:00`).toISOString();
    }

    const firstRef = `${key}-p35-one`;
    const firstAt = await confirmPayment(firstRef, "6000");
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

    await confirmPayment(`${key}-p35-two`, "4000");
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
    console.log(`${order.orderNumber}: ${month} 6000 + 4000 KZT, ${currentMonth} accrued 0, historical bank 10000, credit 10000`);
  } finally {
    const periods = { supplierOrganizationId: supplier.organizationId };
    const revisions = await db.commissionPackageRevision.findMany({ where: { period: periods }, select: { id: true, notificationId: true } });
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
