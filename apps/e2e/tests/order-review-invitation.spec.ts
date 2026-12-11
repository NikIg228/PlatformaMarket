import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { notificationInboxSchema } from "@marketplace/schemas";
import { offerPromotionFixture } from "../fixtures/offer-promotion";
import { workspaceFixture } from "../fixtures/workspace-session";

test("full receipt invites only the clinic employee who received the final shipment", async ({ page, browser, request }, info) => {
  const f = await offerPromotionFixture();
  const { db, buyer, supplier } = f;
  const clinicOrg = buyer.organizationId;
  const title = "Оцените поставщика";
  const bearer = (actor: { accessToken: string }) => ({ authorization: `Bearer ${actor.accessToken}` });
  const second = await browser.newContext();
  let staffId: string | undefined;
  let orderId: string | undefined;
  try {
    const staff = await db.user.create({ data: { displayName: "Сотрудник тестовой клиники", email: `review-${f.key}@example.invalid`, emailVerifiedAt: new Date() } });
    staffId = staff.id;
    for (const actor of [buyer, supplier, f.operator]) {
      const role = await db.role.findFirstOrThrow({ where: { organizationId: actor.organizationId } });
      const codes = actor === buyer ? ["notification.view", "trust.review.create"] : ["notification.view"];
      for (const code of codes) await db.rolePermission.create({ data: { role: { connect: { id: role.id } }, permission: { connect: { code } } } });
      if (actor === buyer) await db.organizationMembership.create({ data: {
        userId: staff.id, organizationId: clinicOrg, status: "ACTIVE", roles: { create: { roleId: role.id } },
      } });
    }
    const finalReceiver = await workspaceFixture(db, "BUYER", { userId: staff.id, organizationId: clinicOrg, displayName: staff.displayName });
    await page.addInitScript(session => sessionStorage.setItem("dentmarket:buyer-session", JSON.stringify(session)), finalReceiver);
    await second.addInitScript(session => sessionStorage.setItem("dentmarket:supplier-session", JSON.stringify(session)), supplier);
    const supplierPage = await second.newPage();
    const offer = await db.supplierOffer.findUniqueOrThrow({ where: { id: f.main.id } });
    const warehouse = await db.warehouse.findFirstOrThrow({ where: { supplierOrganizationId: supplier.organizationId } });
    const line = { offerId: offer.id, quantity: 10, unitPriceMinor: 1000, totalPriceMinor: 10000, currency: "KZT" };
    const cart = await db.cart.create({ data: { buyerOrganizationId: clinicOrg, status: "CHECKED_OUT", items: { create: { ...line, priceSource: "MANUAL", pricingSnapshot: {} } } }, include: { items: true } });
    const order = await db.supplierOrder.create({ data: {
      orderNumber: `REVIEW-${f.key.slice(0, 8)}`, buyer: { connect: { id: clinicOrg } }, supplier: { connect: { id: supplier.organizationId } },
      status: "SHIPPED", paymentStatus: "PAID", commerceDataset: "TEST", subtotalAmountMinor: 10000, currency: "KZT",
      checkout: { create: { cartId: cart.id, buyerOrganizationId: clinicOrg, status: "COMPLETED", totalAmountMinor: 10000, currency: "KZT", idempotencyKey: f.key, pricingSnapshot: {} } },
      items: { create: { ...line, cartItemId: cart.items[0]!.id, productVariantId: offer.productVariantId, warehouseId: warehouse.id,
        acceptedQuantity: 10, status: "CONFIRMED", offerSnapshot: {}, inventorySnapshot: {} } },
    }, include: { items: true } });
    orderId = order.id;
    const shipments = await Promise.all([8, 2].map(quantity => db.shipment.create({ data: {
      supplierOrderId: order.id, warehouseId: warehouse.id, shipmentNumber: `${order.orderNumber}-${quantity}`, method: "PICKUP", pickup: true,
      status: "DISPATCHED", dispatchedAt: new Date(), recipientName: "Тестовая клиника",
      items: { create: { supplierOrderItemId: order.items[0]!.id, quantity } },
    }, include: { items: true } })));

    const inbox = async (actor: { accessToken: string; organizationId: string }, unreadOnly = false) => {
      const response = await request.get(`/api/notifications/organizations/${actor.organizationId}/inbox?category=orders&unreadOnly=${unreadOnly}`, { headers: bearer(actor) });
      expect(response.status(), await response.text()).toBe(200);
      return notificationInboxSchema.parse(await response.json()).items.filter(item => item.title === title);
    };
    const reviewState = async () => {
      const response = await request.get(`/api/trust/orders/${order.id}/review-state`, { headers: bearer(finalReceiver) });
      expect(response.status(), await response.text()).toBe(200);
      return response.json();
    };
    const workflow = `/api/supplier-orders/${order.id}/workflow`;
    const receipt = async (actor: { accessToken: string }, index: number) => {
      const response = await request.get(workflow, { headers: bearer(actor) });
      expect(response.status(), await response.text()).toBe(200);
      return { action: "RECEIVE_SHIPMENT", expectedVersion: (await response.json()).version, idempotencyKey: randomUUID(), shipmentId: shipments[index]!.id,
        items: [{ shipmentItemId: shipments[index]!.items[0]!.id, deliveredQuantity: index === 0 ? "8" : "2" }] };
    };
    const confirm = (actor: { accessToken: string }, data: object) => request.post(workflow, { headers: bearer(actor), data });
    expect((await confirm(supplier, await receipt(buyer, 0))).status()).toBe(403);
    expect(await reviewState()).toMatchObject({ eligible: false, review: null });
    expect(await inbox({ ...finalReceiver, organizationId: clinicOrg })).toEqual([]);
    const partial = await confirm(buyer, await receipt(buyer, 0));
    expect(partial.status(), await partial.text()).toBe(201);
    expect(await reviewState()).toMatchObject({ eligible: false, review: null });
    expect(await inbox(buyer)).toEqual([]);
    expect(await inbox(finalReceiver)).toEqual([]);

    const data = await receipt(finalReceiver, 1);
    const replies = await Promise.all([confirm(finalReceiver, data), confirm(finalReceiver, data)]);
    for (const reply of replies) expect(reply.status(), await reply.text()).toBe(201);
    expect(await replies[0]!.json()).toEqual(await replies[1]!.json());
    expect((await confirm(finalReceiver, await receipt(finalReceiver, 1))).status()).toBe(409);
    const notifications = await inbox(finalReceiver, true);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ readScope: "personal", readAt: null, target: { type: "order", id: order.id } });
    expect((await request.post(`/api/notifications/${notifications[0]!.id}/read`, { headers: bearer(buyer) })).status()).toBe(404);
    expect(await inbox(buyer)).toEqual([]);
    expect(await inbox(supplier)).toEqual([]);
    expect(await inbox(f.operator)).toEqual([]);
    expect(await reviewState()).toMatchObject({ eligible: true, review: null });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/clinic/notifications");
    const invitation = page.getByRole("article").filter({ hasText: title });
    await expect(invitation).toHaveCount(1);
    await expect(invitation).toContainText(order.orderNumber);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("clinic-review-invitation-390.png"), animations: "disabled" });
    const read = invitation.getByRole("button", { name: `Прочитано: ${title}` });
    await read.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => inbox(finalReceiver, true)).toEqual([]);
    await page.reload();
    await expect(invitation).toHaveCount(1);
    await expect(invitation.getByRole("button", { name: `Прочитано: ${title}` })).toHaveCount(0);
    const openOrder = invitation.getByRole("link", { name: "Открыть заказ" });
    await openOrder.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Отправить отзыв" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Отправить отзыв" })).toBeDisabled();
    await supplierPage.goto("/supplier/notifications");
    const supplierInbox = supplierPage.getByRole("region", { name: "История уведомлений" });
    await expect(supplierInbox.getByText("Уведомлений пока нет", { exact: true })).toBeVisible();
    await supplierPage.screenshot({ path: info.outputPath("supplier-inbox.png"), animations: "disabled" });
    expect(await db.notification.findMany({ where: { aggregateId: order.id, eventType: "OrderReviewInvitation" }, select: { channel: true, recipientUserId: true } }))
      .toEqual([{ channel: "IN_APP", recipientUserId: staff.id }]);
  } finally {
    await second.close();
    if (orderId) await db.shipment.deleteMany({ where: { supplierOrderId: orderId } });
    if (staffId) {
      await db.auditLog.deleteMany({ where: { actorId: staffId } });
      await db.authSession.deleteMany({ where: { userId: staffId } });
      await db.organizationMembership.deleteMany({ where: { userId: staffId } });
      await db.user.delete({ where: { id: staffId } });
    }
    await f.dispose();
  }
});
