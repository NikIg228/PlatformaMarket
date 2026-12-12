import { expect, test, type APIResponse } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

async function created(response: APIResponse) {
  expect(response.status(), await response.text()).toBe(201);
  return response.json();
}

test("clinic and supplier keep Kazakh in notification history, order links and filter resets", async ({ page, request }) => {
  const fixture = await offerPromotionFixture();
  const { db, buyer, supplier, main } = fixture;
  let orderId: string | undefined;
  try {
    const headers = { authorization: `Bearer ${buyer.accessToken}` };
    const cart = await created(await request.post(`/api/buyers/${buyer.organizationId}/carts`, { headers, data: { currency: "KZT" } }));
    await created(await request.post(`/api/carts/${cart.id}/items`, { headers, data: { offerId: main.id, quantity: 3 } }));
    const checkout = await created(await request.post(`/api/carts/${cart.id}/checkout`, { headers, data: { idempotencyKey: randomUUID() } }));
    const order = await db.supplierOrder.findFirstOrThrow({ where: { checkoutId: checkout.id } });
    orderId = order.id;
    const permission = await db.permission.findUniqueOrThrow({ where: { code: "notification.view" } });
    for (const actor of [buyer, supplier]) {
      const role = await db.role.findFirstOrThrow({ where: { organizationId: actor.organizationId } });
      await db.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
      await db.notification.create({ data: { recipientOrganizationId: actor.organizationId, recipientUserId: actor.userId,
        eventType: "SupplierOrderConfirmed", channel: "IN_APP", status: "SENT", subject: "Тестовое событие о заказе",
        body: "Содержимое сообщения", aggregateType: "SupplierOrder", aggregateId: order.id, idempotencyKey: randomUUID(),
      } });
    }
    await page.addInitScript(({ buyer, supplier }) => {
      sessionStorage.setItem("dentmarket:buyer-session", JSON.stringify(buyer));
      sessionStorage.setItem("dentmarket:supplier-session", JSON.stringify(supplier));
    }, { buyer, supplier });
    for (const [role, width] of [["clinic", 390], ["supplier", 1440]] as const) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`/${role}/notifications?lang=kk`);
      const history = page.getByRole("region", { name: "Құлақтандырулар тарихы" });
      await expect(history.getByRole("tab", { name: "Барлығы", exact: true })).toBeVisible();
      const message = history.getByRole("article").filter({ hasText: order.orderNumber });
      const link = message.getByRole("link", { name: "Ашу", exact: true });
      await expect(link).toHaveAttribute("href", `/${role}/orders/${order.id}?lang=kk`);
      await link.click();
      await expect(page).toHaveURL(new RegExp(`/${role}/orders/${order.id}\\?lang=kk$`));
      await page.goto(`/${role}/orders?lang=kk&q=missing-${fixture.key}`);
      await page.getByRole("button", { name: "Сбросить фильтры", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/${role}/orders\\?lang=kk$`));
      await expect(page.getByRole("link", { name: order.orderNumber, exact: true }).filter({ visible: true }).first()).toHaveAttribute("href", `/${role}/orders/${order.id}?lang=kk`);
      const analytics = page.getByRole("link", { name: role === "clinic" ? "Сатып алу талдауы" : "Сату талдауы", exact: true });
      await expect(analytics).toHaveAttribute("href", `/${role}/analytics?lang=kk`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.goto("/supplier/notifications?lang=en");
    await expect(page.getByRole("region", { name: "История уведомлений" }).getByRole("tab", { name: "Все", exact: true })).toBeVisible();
  } finally {
    if (orderId) await db.notification.deleteMany({ where: { aggregateId: orderId } });
    await fixture.dispose();
  }
});
