import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("П34: выпуск, доставка уведомления, банковская сверка и исправление в кабинете поставщика", async ({ page, request }, info) => {
  test.setTimeout(240_000);
  const fixture = await offerPromotionFixture();
  const { db, supplier, buyer, operator, key } = fixture;
  const root = "/commission-packages";
  const local = new Date(Date.now() + 5 * 3_600_000);
  const previous = (offset: number) => new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - offset, 1)).toISOString().slice(0, 7);
  const month = previous(2), returnMonth = previous(1);
  const api = async (actor: typeof supplier, path: string, data?: unknown, status = data === undefined ? 200 : 201) => {
    const headers = { authorization: `Bearer ${actor.accessToken}` };
    const response = data === undefined ? await request.get(`/api${path}`, { headers }) : await request.post(`/api${path}`, { headers, data });
    const text = await response.text();
    expect(response.status(), `${path}: ${text}`).toBe(status);
    return text ? JSON.parse(text) : null;
  };
  try {
    await db.organization.updateMany({ where: { id: { in: [supplier.organizationId, operator.organizationId] } }, data: { commerceDataset: "TEST" } });
    for (const [actor, codes] of [[supplier, ["notification.view"]], [operator, ["notification.manage", "payment.reconcile"]]] as const) {
      const role = await db.role.findFirstOrThrow({ where: { organizationId: actor.organizationId } });
      const permissions = await db.permission.findMany({ where: { code: { in: [...codes] } } });
      expect(permissions).toHaveLength(codes.length);
      await db.rolePermission.createMany({ skipDuplicates: true, data: permissions.map(permission => ({ roleId: role.id, permissionId: permission.id })) });
    }
    const cart = await db.cart.create({ data: { buyerOrganizationId: buyer.organizationId, createdById: buyer.userId } });
    const order = await db.supplierOrder.create({ data: {
      orderNumber: `P34-${key.slice(0, 12)}`, subtotalAmountMinor: "10000000", currency: "KZT", commerceDataset: "TEST",
      supplier: { connect: { id: supplier.organizationId } }, buyer: { connect: { id: buyer.organizationId } },
      checkout: { create: { cartId: cart.id, buyerOrganizationId: buyer.organizationId, totalAmountMinor: "10000000", currency: "KZT", idempotencyKey: key, pricingSnapshot: {} } },
    } });
    const fact = (suffix: string, kind: string, occurredAt: string, goodsAmountMinor: string, commissionAmountMinor: string) =>
      db.commerceMetricEvent.create({ data: { supplierOrderId: order.id, sourceKey: `${key}:${suffix}`, kind, occurredAt: new Date(occurredAt), goodsAmountMinor, commissionAmountMinor } });
    await fact("eight", "RECEIVED", `${month}-02T10:00:00+05:00`, "8000000", "800000");
    await fact("two", "RECEIVED", `${month}-04T10:00:00+05:00`, "2000000", "200000");
    await fact("preliminary", "CREATED", `${month}-01T09:00:00+05:00`, "10000000", "1000000");

    const command = { supplierId: supplier.organizationId, month };
    await api(supplier, `${root}/operator/publish`, command, 403);
    await api(buyer, root, undefined, 403);
    await api(operator, `${root}/operator/publish`, { ...command, month: previous(0) }, 400);
    const [first, replay] = await Promise.all([api(operator, `${root}/operator/publish`, command), api(operator, `${root}/operator/publish`, command)]);
    expect(replay.id).toBe(first.id);
    expect(first).toMatchObject({ commissionMinor: "1000000", confirmedMinor: "0", status: "AWAITING_PAYMENT", noticeSentAt: null, dueAt: null });
    expect(first.documents.map(({ kind }: { kind: string }) => kind).sort()).toEqual(["ACT", "CALCULATION", "INVOICE"]);
    await api(buyer, `${root}/${first.id}/documents/INVOICE`, undefined, 403);
    await api(supplier, `${root}/${first.id}/documents/INVOICE?scope=operator`, undefined, 403);

    const noticePath = `/notifications/organizations/${supplier.organizationId}/inbox?category=payments`;
    const revision = await db.commissionPackageRevision.findUniqueOrThrow({ where: { id: first.id } });
    expect((await api(supplier, noticePath)).items).toHaveLength(0);
    await db.notification.update({ where: { id: revision.notificationId }, data: { status: "FAILED" } });
    expect((await api(supplier, root)).packages[0]).toMatchObject({ noticeStatus: "FAILED", dueAt: null });
    expect((await api(supplier, noticePath)).items).toHaveLength(0);
    await api(operator, "/notifications/process", {});
    const dispatched = (await api(supplier, root)).packages[0];
    expect(dispatched.noticeStatus).toBe("SENT");
    expect(dispatched.noticeSentAt).not.toBeNull();
    const expectedDue = new Date(dispatched.noticeSentAt);
    // Test policy is UTC+5, Monday–Friday; independently count five local dates.
    expectedDue.setTime(+expectedDue + 5 * 3_600_000);
    for (let working = 0; working < 5;) {
      expectedDue.setUTCDate(expectedDue.getUTCDate() + 1);
      if (expectedDue.getUTCDay() % 6 !== 0) working++;
    }
    expectedDue.setUTCHours(13, 0, 0, 0);
    expect(dispatched.dueAt).toBe(expectedDue.toISOString());
    const inbox = await api(supplier, noticePath);
    expect(inbox.items).toEqual([expect.objectContaining({ readAt: null, target: expect.objectContaining({ type: "commissionPackage", id: first.id }) })]);
    await api(supplier, `/notifications/${revision.notificationId}/read`, {});
    await api(operator, "/notifications/process", {});
    expect((await api(supplier, root)).packages[0].dueAt).toBe(dispatched.dueAt);
    expect(await db.notification.count({ where: { aggregateId: first.id } })).toBe(1);
    expect(await db.notificationDeliveryAttempt.count({ where: { notificationId: revision.notificationId, status: "SENT" } })).toBe(1);

    await page.addInitScript(actor => sessionStorage.setItem("dentmarket:supplier-session", JSON.stringify(actor)), supplier);
    const operatorPage = await page.context().newPage();
    await operatorPage.addInitScript(actor => sessionStorage.setItem("dentmarket_admin_session", JSON.stringify({
      ...actor, user: { id: actor.userId, displayName: "Тестовый оператор" }, expiresAt: actor.accessTokenExpiresAt,
    })), operator);
    await Promise.all([page.goto(`/supplier/analytics#commission-${first.id}`), operatorPage.goto("/admin?section=analytics")]);
    const item = page.locator(`#commission-${first.id}`);
    const operatorSection = operatorPage.getByRole("region", { name: "Месячные комплекты комиссии" });
    await operatorSection.getByLabel("ID поставщика").fill(supplier.organizationId);
    await operatorSection.getByLabel("Расчётный месяц").fill(month);
    const bankForm = operatorSection.locator(`#commission-${first.id}`);
    const reloadSupplier = () => page.getByRole("button", { name: "Обновить комплекты" }).click();
    const reloadOperator = () => operatorSection.getByRole("button", { name: "Найти комплекты" }).click();
    await expect(item.getByText("Ожидает оплаты")).toBeVisible();

    // Temporarily remove only the act for this disposable fixture after sending the notification.
    const fileKey = { revisionId: first.id, kind: "ACT" as const };
    const act = await db.commissionPackageFile.delete({ where: { revisionId_kind: fileKey } });
    try {
      expect((await api(supplier, root)).packages[0]).toMatchObject({ noticeStatus: "SENT", dueAt: null });
      await Promise.all([reloadSupplier(), reloadOperator()]);
      for (const [card, name] of [[item, "supplier"], [bankForm, "operator"]] as const) {
        await expect(card.getByText("Ожидается полный комплект документов", { exact: true })).toBeVisible();
        await expect(card.getByText("Не хватает «Акт оказанных услуг».", { exact: true })).toBeVisible();
        await expect(card.getByText("Ожидается отправка уведомления", { exact: true })).toHaveCount(0);
        await expect(card.locator("time")).toHaveCount(0);
        await expect(card.getByRole("button", { name: "Акт оказанных услуг", exact: true })).toHaveCount(0);
        await card.screenshot({ path: info.outputPath(`${name}-missing-act.png`) });
      }
    } finally {
      await db.commissionPackageFile.create({ data: act });
    }
    await Promise.all([reloadSupplier(), reloadOperator()]);
    for (const card of [item, bankForm]) {
      await expect(card.locator("time")).toHaveAttribute("datetime", dispatched.dueAt);
      await expect(card.getByText("Не хватает «Акт оказанных услуг».", { exact: true })).toHaveCount(0);
      await expect(card.getByRole("button", { name: "Акт оказанных услуг", exact: true })).toBeEnabled();
    }
    expect(await db.notificationDeliveryAttempt.count({ where: { notificationId: revision.notificationId, status: "SENT" } })).toBe(1);
    const originalHashes: Record<string, string> = {};
    for (const [label, kind] of [["Счёт на оплату комиссии", "INVOICE"], ["Расчёт комиссии по заказам", "CALCULATION"], ["Акт оказанных услуг", "ACT"]]) {
      const downloading = page.waitForEvent("download");
      await item.getByRole("button", { name: label }).click();
      const download = await downloading;
      const contents = await readFile((await download.path())!);
      expect(Buffer.from(contents.subarray(0, 5)).toString()).toBe("%PDF-");
      originalHashes[kind!] = createHash("sha256").update(contents).digest("hex");
      expect(originalHashes[kind!]).toBe(first.documents.find((file: { kind: string }) => file.kind === kind).sha256);
    }

    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("Synthetic bank confirmation, P34");
    const proof = Buffer.from(await pdf.save());
    await api(supplier, `${root}/${first.id}/receipts`, { fileName: "wrong.pdf", contentBase64: "bm90IGEgcGRm" }, 400);
    await item.getByLabel("Квитанция об оплате").setInputFiles({ name: "receipt-p34.pdf", mimeType: "application/pdf", buffer: proof });
    await item.getByRole("button", { name: "Прикрепить квитанцию" }).click();
    await expect(item.getByText("Квитанция на проверке")).toBeVisible();
    const declaration = await api(supplier, `${root}/${first.id}/receipts`, { fileName: "same.pdf", contentBase64: proof.toString("base64") });
    expect(declaration).toMatchObject({ confirmedMinor: "0", outstandingMinor: "1000000", dueAt: dispatched.dueAt });
    expect(declaration.receipts).toHaveLength(1);
    const receiptUrl = `/api${root}/${first.id}/receipts/${declaration.receipts[0].id}?scope=operator`;
    const observedReceipt = await request.get(receiptUrl, { headers: { authorization: `Bearer ${operator.accessToken}` } });
    expect(await observedReceipt.body()).toEqual(proof);

    const bankPath = `${root}/operator/${first.id}/bank-receipts`;
    const partial = { bankReference: `${key}-one`, amountMinor: "600000", receivedAt: new Date().toISOString() };
    await api(supplier, bankPath, partial, 403);
    const confirmed = await Promise.all([api(operator, bankPath, partial), api(operator, bankPath, partial)]);
    for (const result of confirmed) expect(result).toMatchObject({ status: "PARTIALLY_PAID", confirmedMinor: "600000", outstandingMinor: "400000" });
    await api(operator, bankPath, { ...partial, amountMinor: "610000" }, 409);
    await page.getByRole("button", { name: "Обновить комплекты" }).click();
    await expect(item.getByText("Частично оплачен")).toBeVisible();
    await expect(item.getByText(/4\s000,00/)).toBeVisible();
    await reloadOperator();
    await bankForm.getByLabel("Номер операции банка").fill(`${key}-two`);
    await bankForm.getByLabel("Сумма, ₸").fill("4000");
    await bankForm.getByLabel("Поступление по времени Казахстана").fill(new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 19));
    await bankForm.getByRole("button", { name: "Подтвердить поступление" }).click();
    await expect(bankForm.getByText("Оплачен", { exact: true })).toBeVisible();
    await operatorPage.close();
    await page.getByRole("button", { name: "Обновить комплекты" }).click();
    await expect(item.getByText("Оплачен", { exact: true })).toBeVisible();
    expect((await api(supplier, root)).packages[0]).toMatchObject({ status: "PAID", confirmedMinor: "1000000", outstandingMinor: "0" });
    await expect(item.getByRole("button", { name: "Прикрепить квитанцию" })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("supplier-paid.png"), fullPage: true });

    await fact("return", "RETURNED", `${returnMonth}-01T00:00:00+05:00`, "2000000", "-200000");
    const adjustment = await api(operator, `${root}/operator/publish`, { ...command, month: returnMonth });
    expect(adjustment).toMatchObject({ status: "NO_PAYMENT_DUE", commissionMinor: "-200000", invoiceMinor: "0" });
    expect((await api(supplier, root)).packages.find((item: { id: string }) => item.id === first.id).commissionMinor).toBe("1000000");
    await fact("corrected", "RETURNED", `${month}-05T16:00:00+05:00`, "1000000", "-100000");
    const correctionPath = `${root}/operator/${first.id}/correct`;
    const correction = { expectedRevision: 1, reason: "Уточнено подтверждение возврата" };
    const corrected = await api(operator, correctionPath, correction);
    expect(corrected).toMatchObject({ revision: 2, dueAt: null, commissionMinor: "900000", confirmedMinor: "1000000", outstandingMinor: "0" });
    expect((await api(operator, correctionPath, correction)).id).toBe(corrected.id);
    await api(operator, correctionPath, { ...correction, reason: "Другая причина" }, 409);
    await page.getByRole("button", { name: "Обновить комплекты" }).click();
    await expect(item.getByText("Заменён новой версией")).toBeVisible();
    await expect(page.locator(`#commission-${corrected.id}`).getByText("Причина исправления: Уточнено подтверждение возврата")).toBeVisible();
    const original = await request.get(`/api${root}/${first.id}/documents/INVOICE`, { headers: { authorization: `Bearer ${supplier.accessToken}` } });
    expect(createHash("sha256").update(await original.body()).digest("hex")).toBe(originalHashes.INVOICE);
    await page.setViewportSize({ width: 390, height: 844 });
    const correctionItem = page.locator(`#commission-${corrected.id}`);
    await correctionItem.getByRole("button", { name: "Счёт на оплату комиссии" }).focus();
    await expect(correctionItem.getByRole("button", { name: "Счёт на оплату комиссии" })).toBeFocused();
    expect(await correctionItem.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    console.log(`P34 ${order.orderNumber}: 10000 → 6000 + 4000 paid, later −2000, corrected 9000, due ${dispatched.dueAt}`);
  } finally {
    const filter = { period: { supplierOrganizationId: supplier.organizationId } };
    const revisions = await db.commissionPackageRevision.findMany({ where: filter, select: { id: true, notificationId: true } });
    const ids = revisions.map(revision => revision.id);
    await db.commissionBankReceipt.deleteMany({ where: filter });
    await db.commissionPaymentProof.deleteMany({ where: { revisionId: { in: ids } } });
    await db.commissionPackageFile.deleteMany({ where: { revisionId: { in: ids } } });
    await db.commissionPackageRevision.deleteMany({ where: filter });
    await db.commissionPeriod.deleteMany({ where: { supplierOrganizationId: supplier.organizationId } });
    await db.notification.deleteMany({ where: { id: { in: revisions.map(revision => revision.notificationId) } } });
    await db.uploadAsset.deleteMany({ where: { organizationId: supplier.organizationId, purpose: "commission-payment-proof" } });
    await fixture.dispose();
  }
});
