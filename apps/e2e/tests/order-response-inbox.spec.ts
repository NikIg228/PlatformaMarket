import { expect, test, type APIResponse } from "@playwright/test";
import { defaultSupplierCalendar } from "@marketplace/schemas";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("the supplier receives one actionable reminder and the timer stops after a substantive reply", async ({ page, request, browser }) => {
  const fixture = await offerPromotionFixture();
  const { db, buyer, supplier, main } = fixture;
  const supplierContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const supplierPage = await supplierContext.newPage();
  const headers = ({ accessToken }: { accessToken: string }) => ({ authorization: `Bearer ${accessToken}` });
  const created = async (response: APIResponse) => {
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  };
  let orderId: string | undefined;
  try {
    for (const actor of [supplier, buyer]) {
      const role = await db.role.findFirstOrThrow({ where: { organizationId: actor.organizationId }, select: { id: true } });
      await db.role.update({ where: { id: role.id }, data: { permissions: { create: { permission: { connect: { code: "notification.view" } } } } } });
    }
    const cart = await created(await request.post(`/api/buyers/${buyer.organizationId}/carts`, { headers: headers(buyer), data: { currency: "KZT" } }));
    await created(await request.post(`/api/carts/${cart.id}/items`, { headers: headers(buyer), data: { offerId: main.id, quantity: 3 } }));
    const checkout = await created(await request.post(`/api/carts/${cart.id}/checkout`, { headers: headers(buyer), data: { idempotencyKey: randomUUID() } }));
    const order = await db.supplierOrder.findFirstOrThrow({ where: { checkoutId: checkout.id }, include: { items: true } });
    orderId = order.id;
    const start = new Date(Date.now() - 46 * 60_000);
    const time = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
    const calendar = defaultSupplierCalendar();
    calendar.week = calendar.week.map(day => ({ ...day, intervals: [{ fromMinute: 0, toMinute: 1440 }] }));
    await db.supplierOrder.update({ where: { id: order.id }, data: { responseStartedAt: start, responseDeadlineAt: time(60),
      responseCalendar: { source: "SUPPLIER", version: 1, calendar } } });
    const require = createRequire(__filename);
    const { OrderResponseService } = require("../../api/dist/src/modules/commerce/order-response.service.js") as {
      OrderResponseService: new (client: typeof db, queue: object) => { processOrder(id: string, now: Date): Promise<void> };
    };
    const first = new OrderResponseService(db, {}), second = new OrderResponseService(db, {});
    await first.processOrder(order.id, new Date(time(45).getTime() - 1));
    expect(await db.notification.count({ where: { aggregateId: order.id, eventType: "SupplierResponseReminder" } })).toBe(0);
    await Promise.all([first.processOrder(order.id, time(45)), second.processOrder(order.id, time(45))]);

    await supplierPage.addInitScript(session => sessionStorage.setItem("dentmarket:supplier-session", JSON.stringify(session)), supplier);
    await page.addInitScript(session => sessionStorage.setItem("dentmarket:buyer-session", JSON.stringify(session)), buyer);
    await supplierPage.goto("/supplier/notifications");
    const item = supplierPage.getByRole("article").filter({ hasText: "Заказ ожидает ответа 45 рабочих минут" });
    await expect(item).toHaveCount(1);
    await expect(item).toContainText(order.orderNumber);
    expect(await supplierPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const link = item.getByRole("link", { name: "Открыть заказ", exact: true });
    await link.focus();
    await supplierPage.keyboard.press("Enter");
    await expect(supplierPage).toHaveURL(url => url.pathname === `/supplier/orders/${order.id}`);

    const warehouse = await db.warehouse.findFirstOrThrow({ where: { supplierOrganizationId: supplier.organizationId } });
    const row = order.items[0]!;
    const readyAt = new Date(Date.now() + 2 * 86_400_000).toISOString();
    await created(await request.post(`/api/supplier-orders/${order.id}/proposals`, { headers: headers(supplier), data: {
      action: "PUBLISH", expectedVersion: order.version, reason: "Проверено наличие двух единиц", idempotencyKey: randomUUID(),
      proposal: { lines: [{ lineId: row.id, sourceItemId: row.id, offerId: main.id, warehouseId: warehouse.id, quantity: "2", unitPriceMinor: "100000", giftForLineId: null, priceTerms: "", readyAt }],
        delivery: { method: "PICKUP", address: "Учебный адрес, 1", readyAt }, terms: "Самовывоз со склада" },
    } }));
    await first.processOrder(order.id, time(120));
    expect(await db.notification.findMany({ where: { aggregateId: order.id, eventType: { startsWith: "SupplierResponse" } },
      select: { eventType: true, recipientOrganizationId: true } })).toEqual([{ eventType: "SupplierResponseReminder", recipientOrganizationId: supplier.organizationId }]);
    const answered = await db.supplierOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(answered).toMatchObject({ responseReceivedAt: expect.any(Date), responseSupportTicketId: null });
    expect(answered.responseReceivedAt!.getTime()).toBeLessThan(time(60).getTime());
    await page.goto("/clinic/notifications");
    await expect(page.getByText("Уведомлений пока нет", { exact: true })).toBeVisible();
    await page.goto(`/clinic/orders/${order.id}`);
    await expect(page.getByText("Поставщик предложил изменения", { exact: true })).toBeVisible();
  } finally {
    await supplierContext.close();
    if (orderId) {
      await db.notification.deleteMany({ where: { aggregateId: orderId } });
      await db.auditLog.deleteMany({ where: { entityId: orderId, action: { startsWith: "order.response." } } });
    }
    await fixture.dispose();
  }
});
