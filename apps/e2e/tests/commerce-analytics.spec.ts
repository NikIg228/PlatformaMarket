import { expect, test } from "@playwright/test";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("CORE07: supplier confirmation and three-role analytics at desktop/mobile", async ({ page, request }, testInfo) => {
  const fixture = await offerPromotionFixture({ operatorOrderRead: true });
  const { db, supplier, buyer, operator, main } = fixture;
  await db.organization.updateMany({ where: { id: { in: [buyer.organizationId, supplier.organizationId] } }, data: { commerceDataset: "TEST" } });
  await page.addInitScript(({ supplier, buyer, operator }) => {
    sessionStorage.setItem("dentmarket:supplier-session", JSON.stringify(supplier));
    sessionStorage.setItem("dentmarket:buyer-session", JSON.stringify(buyer));
    sessionStorage.setItem("dentmarket_admin_session", JSON.stringify({ ...operator, actorId: operator.userId, user: { id: operator.userId }, activeOrganizationId: operator.organizationId }));
  }, { supplier, buyer, operator });
  const post = async (path: string, body: unknown) => {
    const response = await request.post(`/api${path}`, { headers: { authorization: `Bearer ${buyer.accessToken}` }, data: body });
    expect(response.status(), await response.text()).toBe(201); return response.json();
  };
  try {
    supplier.organizationDisplayName = `Analytics supplier ${fixture.key}`;
    await db.organization.update({ where: { id: supplier.organizationId }, data: { displayName: supplier.organizationDisplayName } });
    const cart = await post(`/buyers/${buyer.organizationId}/carts`, { currency: "KZT" });
    await post(`/carts/${cart.id}/items`, { offerId: main.id, quantity: 3 });
    const checkout = await post(`/carts/${cart.id}/checkout`, { idempotencyKey: `analytics-${fixture.key}`, deliveryRequest: { method: "PICKUP" } });
    const order = checkout.supplierOrders[0];
    expect(order.deliveryRequest).toEqual({ method: "PICKUP" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/supplier/orders/${order.id}`);
    await page.getByRole("button", { name: "Проверить и подтвердить", exact: true }).click();
    await page.getByLabel(`Подтверждаемое количество: ${main.name}`, { exact: true }).fill("2");
    await page.getByLabel(`Категория причины: ${main.name}`, { exact: true }).selectOption("STOCK");
    await page.getByLabel(`Причина изменения: ${main.name}`, { exact: true }).fill("В наличии осталось две упаковки");
    await page.getByRole("textbox", { name: "Адрес самовывоза", exact: true }).fill("Учебный адрес, 1");
    const readyDate = new Date(Date.now() + 86_400_000);
    await page.getByRole("button", { name: /^Готовность заказа .*: дата$/ }).click();
    if (readyDate.getMonth() !== new Date().getMonth()) {
      await page.getByRole("button", { name: "Следующий месяц", exact: true }).click();
    }
    await page.getByRole("grid").getByRole("button", {
      name: new Intl.DateTimeFormat("ru", { dateStyle: "long" }).format(readyDate), exact: true,
    }).click();
    await page.getByRole("textbox", { name: /^Готовность заказа .*: время$/ }).fill("12:00");
    const publish = page.getByRole("button", { name: "Предложить изменения", exact: true });
    await publish.focus(); await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText("Предложение отправлено клинике", { exact: true })).toBeVisible();
    await expect.poll(async () => db.commerceMetricEvent.count({ where: { supplierOrderId: order.id, kind: "REFUSED_STOCK" } })).toBe(0);
    await page.goto(`/clinic/orders/${order.id}`);
    await page.getByRole("button", { name: "Посмотреть изменения", exact: true }).click();
    const changes = page.getByRole("dialog", { name: "Изменения заказа" });
    await expect(changes).toContainText("Количество: 3 → 2");
    await changes.getByRole("button", { name: "Принять изменения", exact: true }).click();
    await expect(changes).toHaveCount(0);
    await expect.poll(async () => (await db.supplierOrder.findUniqueOrThrow({ where: { id: order.id } })).proposalState).toBe("AGREED");
    await expect(page.getByRole("heading", { name: "Выбор оплаты", exact: true })).toBeVisible();
    await expect.poll(async () => db.commerceMetricEvent.count({ where: { supplierOrderId: order.id, kind: "REFUSED_STOCK" } })).toBe(1);
    for (const [role, width] of [["clinic", 1440], ["supplier", 390]] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/${role}/analytics`);
      const analytics = page.getByRole("region", { name: "Аналитика заказов", exact: true });
      await expect(analytics.getByText("Рабочие заказы за выбранный период. Тестовые и демонстрационные данные не включены.")).toBeVisible();
      await expect(analytics.getByLabel("Набор данных", { exact: true })).toHaveCount(0);
      await expect(analytics.getByRole("link", { name: order.orderNumber, exact: true })).toHaveCount(0);
      await expect(analytics.getByRole("region", { name: "Комиссия", exact: true })).toHaveCount(role === "clinic" ? 0 : 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
      await page.screenshot({ path: testInfo.outputPath(`analytics-${role}-${width}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    const region = page.getByRole("region", { name: "Аналитика заказов", exact: true });
    const choose = async (name: string, option: string) => {
      await region.getByRole("combobox", { name, exact: true }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    const openTestAnalytics = async () => {
      await page.goto("/admin?section=analytics");
      await choose("Набор данных", "Тестовые");
      await region.getByRole("button", { name: supplier.organizationDisplayName, exact: true }).click();
      await expect(region.getByRole("link", { name: order.orderNumber, exact: true }).first()).toBeVisible();
    };
    await openTestAnalytics();
    const refusalRow = region.getByRole("row").filter({ hasText: "Отказ: остаток" });
    await expect(refusalRow).toHaveCount(1);
    await expect(refusalRow.getByRole("link", { name: order.orderNumber, exact: true })).toBeVisible();
    await expect(refusalRow.getByRole("cell").last()).toHaveText(/0,00\s*₸/);
    await region.locator("summary").filter({ hasText: "Заказы за период" }).click();
    await expect(region.locator("dt").filter({ hasText: /^Создано заказов$/ }).locator("..").locator("dd")).toHaveText("1");
    await expect(region.locator("dt").filter({ hasText: /^Отказы: цена \/ остаток \/ другое$/ }).locator("..").locator("dd")).toHaveText("0 / 1 / 0");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath("analytics-admin-1440.png"), fullPage: true });
    await refusalRow.getByRole("link", { name: order.orderNumber, exact: true }).click();
    await expect(page.getByRole("heading", { name: `Заказ ${order.orderNumber}`, exact: true })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`orderId=${order.id}`));
    await openTestAnalytics();
    const selectedFrom = await region.getByLabel("С даты", { exact: true }).inputValue();
    let fail = true;
    await page.route("**/commerce-analytics?**", async route => { if (fail) { fail = false; await route.abort("failed"); } else await route.continue(); });
    await choose("Часовой пояс", "UTC");
    await expect(region.getByRole("button", { name: "Повторить загрузку", exact: true })).toBeVisible();
    await expect(region.getByLabel("С даты", { exact: true })).toHaveValue(selectedFrom);
    const retry = region.getByRole("button", { name: "Повторить загрузку", exact: true });
    await retry.focus(); await page.keyboard.press("Enter");
    await expect(region.getByRole("link", { name: order.orderNumber, exact: true }).first()).toBeVisible();
    await choose("Набор данных", "Рабочие");
    await expect(region.getByText("Нет событий за этот период", { exact: true })).toBeVisible();
  } finally {
    try { if (!page.isClosed()) await page.goto("about:blank"); }
    finally { await fixture.dispose(); }
  }
});
