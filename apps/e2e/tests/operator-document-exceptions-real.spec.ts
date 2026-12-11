import { expect, test } from "@playwright/test";
import { orderWorkflowResponseSchema } from "@marketplace/schemas";
import { operatorDocumentExceptionsFixture } from "../fixtures/operator-document-exceptions";

test.use({ trace: "off", screenshot: "off" });

test("operator publishes a recommendation and both parties see it on the existing discrepancy", async ({ page, browser, request }) => {
  const fixture = await operatorDocumentExceptionsFixture();
  const { db, orderId, claim, prefix, operator, buyer, supplierActor } = fixture;
  const clinicContext = await browser.newContext();
  const supplierContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(10_000);
  try {
    const orgView = await db.permission.findUniqueOrThrow({ where: { code: "organization.view" } });
    await db.rolePermission.createMany({ data: [buyer.role.id, supplierActor.role.id].map(roleId => ({ roleId, permissionId: orgView.id })) });
    const before = await db.supplierOrder.findUniqueOrThrow({ where: { id: orderId } });
    const { shipment } = fixture;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(({ session, userId }) => sessionStorage.setItem("dentmarket_admin_session", JSON.stringify({
      ...session, activeOrganizationId: session.organizationId, user: { id: userId }, expiresAt: Date.now() + 3_600_000,
    })), { session: operator.session, userId: operator.user.id });
    const query = new URLSearchParams({ section: "overview", queueKind: "DOCUMENT_EXCEPTION", queueQ: prefix });
    await page.goto(`/admin?${query}`);
    await page.getByRole("link", { name: "Открыть объект", exact: true }).click();
    await expect(page.getByRole("heading", { name: `Документальное расхождение · ${before.orderNumber}`, exact: true })).toBeVisible();
    await expect(page.getByRole("table", { name: "Сравнение количеств по расхождению" })).toContainText("8");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    const reason = "Проверено заявление по двум недостающим единицам";
    const nextStep = "Сторонам согласовать довоз двух единиц";
    await page.getByRole("textbox", { name: "Рекомендация оператора", exact: true }).fill(reason);
    await page.getByRole("textbox", { name: "Следующий шаг для сторон", exact: true }).fill(nextStep);
    const submit = page.getByRole("button", { name: "Опубликовать рекомендацию", exact: true });
    await submit.click();
    await page.keyboard.press("Escape");
    await expect(submit).toBeFocused();
    expect(await db.orderDiscrepancyEvent.count({ where: { discrepancyId: claim.id, action: "OPERATOR_REVIEW" } })).toBe(0);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Публикация рекомендации" });
    const published = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith(`/document-exceptions/${claim.id}/recommendation`), { timeout: 10_000 });
    await dialog.getByRole("button", { name: "Подтвердить публикацию" }).click();
    expect((await published).status()).toBe(201);
    await expect(page.getByText("Редакция рассмотрена оператором", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Вернуться к очереди" }).click();
    await expect(page).toHaveURL(url => url.searchParams.get("queueQ") === prefix);
    await expect(page.getByRole("link", { name: "Открыть объект", exact: true })).toHaveCount(0);

    for (const [cabinet, actor, context, storage] of [
      ["clinic", buyer, clinicContext, "dentmarket:buyer-session"],
      ["supplier", supplierActor, supplierContext, "dentmarket:supplier-session"],
    ] as const) {
      const read = await request.get(`/api/supplier-orders/${orderId}/workflow`, { headers: actor.headers });
      expect(read.status(), `${cabinet} workflow status`).toBe(200);
      const workflow = orderWorkflowResponseSchema.safeParse(await read.json());
      expect(workflow.success, workflow.success ? cabinet : workflow.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("\n")).toBe(true);
      const party = await context.newPage();
      party.setDefaultTimeout(10_000);
      await party.addInitScript(({ storage, session }) => sessionStorage.setItem(storage, JSON.stringify(session)), { storage, session: actor.session });
      await party.goto(`/${cabinet}/orders/${orderId}`);
      await party.getByRole("tab", { name: "Отгрузки", exact: true }).click();
      await party.getByRole("button", { name: `Открыть заявление · ${shipment.shipmentNumber} · редакция ${claim.version + 1}`, exact: true }).click();
      const statement = party.getByRole("dialog", { name: "Заявление о расхождении" });
      await expect(statement.getByText(reason, { exact: true })).toBeVisible();
      await expect(statement.getByText(`Следующий шаг: ${nextStep}`, { exact: true })).toBeVisible();
    }
    const after = await db.supplierOrder.findUniqueOrThrow({ where: { id: orderId } });
    expect(after).toEqual(before);
    expect(await db.orderDiscrepancy.findUniqueOrThrow({ where: { id: claim.id } })).toMatchObject({ status: "SUBMITTED", version: claim.version + 1 });
    expect(await db.orderDiscrepancyEvent.count({ where: { discrepancyId: claim.id, action: "OPERATOR_REVIEW" } })).toBe(1);
  } finally {
    await fixture.dispose();
    await Promise.allSettled([clinicContext.close(), supplierContext.close()]);
  }
});
