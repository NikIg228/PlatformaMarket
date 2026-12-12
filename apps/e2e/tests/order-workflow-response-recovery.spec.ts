import { expect, test, type APIResponse } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("a clinic recovers a committed but unacknowledged workflow command before performing another", async ({ page, request }) => {
  const fixture = await offerPromotionFixture();
  const { db, buyer, main } = fixture;
  const headers = { authorization: `Bearer ${buyer.accessToken}` };
  const created = async (response: APIResponse) => {
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  };
  let shipmentId: string | undefined;
  try {
    page.setDefaultTimeout(10_000);
    const cart = await created(await request.post(`/api/buyers/${buyer.organizationId}/carts`, { headers, data: { currency: "KZT" } }));
    await created(await request.post(`/api/carts/${cart.id}/items`, { headers, data: { offerId: main.id, quantity: 3 } }));
    const checkout = await created(await request.post(`/api/carts/${cart.id}/checkout`, { headers, data: { idempotencyKey: randomUUID() } }));
    const order = await db.supplierOrder.findFirstOrThrow({ where: { checkoutId: checkout.id } });
    const item = await db.supplierOrderItem.findFirstOrThrow({ where: { supplierOrderId: order.id } });
    const warehouse = await db.warehouse.findFirstOrThrow({ where: { supplierOrganizationId: order.supplierOrganizationId } });
    await db.supplierOrder.update({ where: { id: order.id }, data: { status: "SHIPPED", paymentStatus: "PAID" } });
    await db.supplierOrderItem.update({ where: { id: item.id }, data: { acceptedQuantity: 3, status: "CONFIRMED" } });
    const shipment = await db.shipment.create({ data: { supplierOrderId: order.id, warehouseId: warehouse.id,
      shipmentNumber: `E2E-${order.orderNumber}`, method: "PICKUP", status: "DISPATCHED", pickup: true,
      recipientName: "Тестовая клиника", dispatchedAt: new Date(),
      items: { create: { supplierOrderItemId: item.id, quantity: 3 } },
    } });
    shipmentId = shipment.id;
    const writes: { action: string; idempotencyKey: string; expectedVersion: number }[] = [];
    let initialStatus: number | undefined;
    await page.route(`**/api/supplier-orders/${order.id}/workflow`, async route => {
      if (route.request().method() !== "POST") return route.continue();
      writes.push(route.request().postDataJSON());
      if (writes.length > 1) return route.continue();
      // The request commits in the real API. Only the browser response is lost.
      const upstream = await route.fetch();
      initialStatus = upstream.status();
      await route.abort("failed");
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(session => sessionStorage.setItem("dentmarket:buyer-session", JSON.stringify(session)), buyer);
    await page.goto(`/clinic/orders/${order.id}`);
    await page.getByRole("tab", { name: "Отгрузки", exact: true }).click();
    const delivery = page.locator(`#shipment-${shipment.id}`);
    await delivery.getByRole("textbox").fill("3");
    const receive = delivery.getByRole("button", { name: "Подтвердить получение", exact: true });
    await receive.click();
    const retry = page.getByRole("button", { name: "Восстановить результат", exact: true });
    await expect(retry).toBeVisible();
    expect(initialStatus).toBe(201);
    expect(await db.supplierOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "DELIVERED" });
    await expect(receive).toHaveCount(0);
    await expect(retry).toBeVisible();
    expect(writes).toHaveLength(1);
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(retry).toHaveCount(0);
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    expect(await db.orderWorkflowEvent.count({ where: { supplierOrderId: order.id, action: "RECEIVE_SHIPMENT" } })).toBe(1);

    await page.getByRole("button", { name: "Повторить заказ", exact: true }).click();
    await expect.poll(() => db.orderWorkflowEvent.count({ where: { supplierOrderId: order.id, action: "REORDER" } })).toBe(1);
    expect(writes).toHaveLength(3);
    expect(writes[2]).toMatchObject({ action: "REORDER" });
    expect(writes[2]?.idempotencyKey).not.toBe(writes[0]?.idempotencyKey);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    if (shipmentId) await db.shipment.deleteMany({ where: { id: shipmentId } });
    await fixture.dispose();
  }
});
