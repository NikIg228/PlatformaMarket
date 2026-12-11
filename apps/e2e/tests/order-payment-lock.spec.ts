import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("T13: clinic cannot switch payment methods while the card outcome is unknown", async ({ page, request }, info) => {
  const fixture = await offerPromotionFixture();
  const { db, buyer, supplier, main, key } = fixture;
  const providerId = randomUUID();
  let orderId: string | undefined;
  const api = async (actor: typeof buyer, path: string, data?: object, status = data ? 201 : 200) => {
    const headers = { authorization: `Bearer ${actor.accessToken}` };
    const result = data ? await request.post(`/api${path}`, { headers, data }) : await request.get(`/api${path}`, { headers });
    const body = await result.json();
    expect(result.status(), `${path}: ${JSON.stringify(body)}`).toBe(status);
    return body;
  };
  try {
    for (const [actor, codes] of [[buyer, ["payment.view", "delivery.view"]], [supplier, ["payment.view", "delivery.view", "document.upload", "document.view", "payment.transfer.confirm"]]] as const) {
      const role = await db.role.findFirstOrThrow({ where: { organizationId: actor.organizationId } });
      const permissions = await db.permission.findMany({ where: { code: { in: [...codes] } } });
      expect(permissions).toHaveLength(codes.length);
      await db.rolePermission.createMany({ data: permissions.map(permission => ({ roleId: role.id, permissionId: permission.id })), skipDuplicates: true });
    }
    const cart = await api(buyer, `/buyers/${buyer.organizationId}/purchase-drafts`, { offerId: main.id, quantity: 2, requestId: randomUUID() });
    const { supplierOrders: [order], id: checkoutId } = await api(buyer, `/carts/${cart.id}/checkout`, {
      expectedVersion: cart.version, idempotencyKey: randomUUID(), deliveryRequest: { method: "PICKUP" },
    });
    orderId = order.id;
    const path = `/supplier-orders/${orderId}`;
    const item = order.items[0];
    const warehouse = await db.warehouse.findFirstOrThrow({ where: { supplierOrganizationId: supplier.organizationId } });
    const readyAt = new Date(Date.now() + 3_600_000).toISOString();
    const published = await api(supplier, `${path}/proposals`, {
      action: "PUBLISH", expectedVersion: order.version, idempotencyKey: randomUUID(), reason: "Тестовый самовывоз", proposal: {
        lines: [{ lineId: item.id, sourceItemId: item.id, offerId: main.id, warehouseId: warehouse.id, quantity: item.quantity, unitPriceMinor: item.unitPriceMinor, giftForLineId: null, priceTerms: "", readyAt }],
        delivery: { method: "PICKUP", address: warehouse.addressLine, readyAt }, terms: "Тест T13",
      },
    });
    const agreed = await api(buyer, `${path}/proposals`, { action: "ACCEPT", expectedVersion: published.version, proposalId: published.proposalId, idempotencyKey: randomUUID() });
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("Synthetic T13 invoice, KZT 2000");
    const invoice = await api(supplier, "/documents/upload", { ownerOrganizationId: supplier.organizationId, supplierOrderId: orderId, kind: "INVOICE", format: "PDF", title: "Тестовый счёт T13", documentNumber: randomUUID(),
      amountMinor: "200000", currency: "KZT", contentBase64: Buffer.from(await pdf.save()).toString("base64"), fileName: "t13.pdf", requiredSignatureCount: 0 });
    await api(supplier, `${path}/workflow`, { action: "ISSUE_INVOICE", documentId: invoice.id, expectedVersion: agreed.version, idempotencyKey: randomUUID() });
    await page.addInitScript(({ buyer, supplier }) => {
      sessionStorage.setItem("dentmarket:buyer-session", JSON.stringify(buyer));
      sessionStorage.setItem("dentmarket:supplier-session", JSON.stringify(supplier));
    }, { buyer, supplier });
    await page.goto(`/clinic/orders/${orderId}`);
    const transfer = page.getByRole("button", { name: "Юрлицо · Банковский перевод" });
    const invoiceDownload = page.getByRole("button", { name: "Скачать счёт на оплату" });
    await transfer.focus();
    await expect(transfer).toBeFocused();
    await transfer.press("Enter");
    await expect(invoiceDownload).toBeVisible();
    await page.getByRole("button", { name: "Перевод по счёту" }).click();
    const transferDialog = page.getByRole("dialog", { name: "Банковский перевод" });
    await expect(transferDialog).toBeVisible();

    // Persist the state left after a gateway timeout, with no external calls in CI.
    const intent = await db.$transaction(async tx => {
      await tx.paymentProvider.create({ data: { id: providerId, code: `T13_${key}`, name: "Synthetic bank", capabilities: {} } });
      const result = await tx.paymentIntent.create({ data: { buyerOrganizationId: buyer.organizationId, providerId, status: "PENDING", cardPayerType: "ORGANIZATION", totalAmountMinor: "200000", currency: "KZT", idempotencyKey: randomUUID(), expiresAt: new Date(Date.now() + 1_800_000) } });
      await tx.paymentAllocation.create({ data: { paymentIntentId: result.id, supplierOrderId: order.id, recipientOrganizationId: supplier.organizationId, grossAmountMinor: "200000", netAmountMinor: "200000", platformFeeMinor: 0 } });
      await tx.supplierOrder.update({ where: { id: order.id }, data: { paymentStatus: "PROCESSING", version: { increment: 1 } } });
      return result;
    });
    const { version } = await api(buyer, `${path}/workflow`);
    const options = await api(buyer, `${path}/payment-options`);
    expect(options).toMatchObject({ selectable: false, cardPayment: { method: "CORPORATE_CARD", status: "PENDING", paymentIntentId: intent.id, checkoutUrl: null } });
    expect(options.methods.map((method: { available: boolean }) => method.available)).toEqual([false, false, false]);
    await api(buyer, `${path}/card-payment`, { method: "PERSONAL_CARD", expectedVersion: version, idempotencyKey: randomUUID() }, 409);
    await api(buyer, `${path}/workflow`, { action: "REPORT_TRANSFER", invoiceDocumentId: invoice.id, expectedVersion: version,
      amountMinor: "200000", paidAt: new Date().toISOString(), idempotencyKey: randomUUID() }, 409);
    expect(await db.orderTransferClaim.count({ where: { supplierOrderId: orderId } })).toBe(0);
    expect(await db.paymentAllocation.count({ where: { supplierOrderId: orderId } })).toBe(1);
    expect(await db.paymentIntent.count({ where: { providerId } })).toBe(1);
    expect(await db.supplierOrder.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ version, paymentStatus: "PROCESSING", manualInvoiceDocumentId: invoice.id, checkoutId });
    await expect(transferDialog).toHaveCount(0, { timeout: 25_000 });

    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 850 });
      await page.reload();
      const pendingStatus = page.getByRole("status").filter({ hasText: "Проверяем результат оплаты" });
      await expect(pendingStatus).toBeInViewport({ ratio: 1 });
      const retryButton = page.getByRole("button", { name: "Продолжить оплату картой" });
      await expect(retryButton).toBeVisible();
      const [statusBox, actionBox] = await Promise.all([pendingStatus.boundingBox(), retryButton.boundingBox()]);
      expect(statusBox!.y + statusBox!.height).toBeLessThan(actionBox!.y);
      await expect(transfer).toBeDisabled();
      await expect(page.getByRole("button", { name: "Физлицо · Оплата картой" })).toBeDisabled();
      await expect(invoiceDownload).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Перевод по счёту" })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`clinic-payment-lock-${width}.png`) });
    }
    await page.goto(`/supplier/orders/${orderId}`);
    await expect(page.getByRole("status").filter({ hasText: "Ожидаем подтверждения банка" })).toBeVisible();
    await expect(invoiceDownload).toHaveCount(0);
    console.log(`${order.orderNumber}: one pending card, transfer and alternate card rejected, historical invoice retained`);
  } finally {
    if (orderId) {
      await db.paymentAllocation.deleteMany({ where: { supplierOrderId: orderId } });
      await db.orderTransferClaim.deleteMany({ where: { supplierOrderId: orderId } });
      await db.supplierOrder.update({ where: { id: orderId }, data: { manualInvoiceDocumentId: null } });
      await db.document.deleteMany({ where: { supplierOrderId: orderId } });
      await db.uploadAsset.deleteMany({ where: { organizationId: supplier.organizationId } });
    }
    await db.paymentIntent.deleteMany({ where: { providerId } });
    await db.paymentProvider.deleteMany({ where: { id: providerId } });
    await fixture.dispose();
  }
});
