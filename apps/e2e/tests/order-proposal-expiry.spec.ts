import { expect, test, type APIResponse } from "@playwright/test";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { orderProposalResultSchema, orderProposalsResponseSchema, type OrderProposalDraft } from "@marketplace/schemas";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("an expired proposal keeps the order and both cabinets wait for new terms", async ({ page, request, browser }, testInfo) => {
  const fixture = await offerPromotionFixture();
  const { db, buyer, supplier, main } = fixture;
  const auth = (actor: { accessToken: string }) => ({ authorization: `Bearer ${actor.accessToken}` });
  const body = async (response: APIResponse) => {
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  };
  const supplierContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const supplierPage = await supplierContext.newPage();
  let orderId: string | undefined;
  try {
    const cart = await body(await request.post(`/api/buyers/${buyer.organizationId}/carts`, { headers: auth(buyer), data: { currency: "KZT" } }));
    await body(await request.post(`/api/carts/${cart.id}/items`, { headers: auth(buyer), data: { offerId: main.id, quantity: 3 } }));
    const checkout = await body(await request.post(`/api/carts/${cart.id}/checkout`, { headers: auth(buyer), data: { idempotencyKey: randomUUID() } }));
    const order = await db.supplierOrder.findFirstOrThrow({ where: { checkoutId: checkout.id }, include: { items: true } });
    orderId = order.id;
    const item = order.items[0]!;
    const warehouse = await db.warehouse.findFirstOrThrow({ where: { supplierOrganizationId: supplier.organizationId } });
    const readyAt = new Date(Date.now() + 2 * 86400000).toISOString();
    const proposal: OrderProposalDraft = {
      lines: [{ lineId: item.id, sourceItemId: item.id, offerId: main.id, warehouseId: warehouse.id, quantity: "2", unitPriceMinor: "100000", giftForLineId: null, priceTerms: "", readyAt }],
      delivery: { method: "PICKUP", address: "Учебный адрес, 1", readyAt }, terms: "Самовывоз со склада",
    };
    const path = `/api/supplier-orders/${order.id}/proposals`;
    const publish = async (expectedVersion: number, reason: string, draft = proposal) => orderProposalResultSchema.parse(await body(await request.post(path, {
      headers: auth(supplier), data: { action: "PUBLISH", expectedVersion, proposal: draft, reason, idempotencyKey: randomUUID() },
    })));
    const first = await publish(order.version, "Доступны 2 единицы товара");
    expect(first.proposalId).not.toBeNull();
    const firstVersion = await db.orderProposal.findUniqueOrThrow({ where: { id: first.proposalId! } });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(session => sessionStorage.setItem("dentmarket:buyer-session", JSON.stringify(session)), buyer);
    await supplierPage.addInitScript(session => sessionStorage.setItem("dentmarket:supplier-session", JSON.stringify(session)), supplier);
    await page.goto(`/clinic/orders/${order.id}`);
    await supplierPage.goto(`/supplier/orders/${order.id}`);
    await expect(page.getByText("Поставщик предложил изменения", { exact: true })).toBeVisible();
    await expect(supplierPage.getByText("Предложение отправлено клинике", { exact: true })).toBeVisible();

    const require = createRequire(__filename);
    const { OrderProposalTimersService } = require("../../api/dist/src/modules/commerce/order-proposal-timers.service.js") as {
      OrderProposalTimersService: new (client: typeof db, queue: object) => { processOrder(id: string, now: Date): Promise<void> };
    };
    const service = () => new OrderProposalTimersService(db, {});
    const expiredAt = firstVersion.expiresAt;
    await Promise.all([service().processOrder(order.id, expiredAt), service().processOrder(order.id, expiredAt)]);
    const persisted = await db.supplierOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(persisted).toMatchObject({ status: order.status, paymentStatus: "UNPAID", proposalState: "REVIEW_REQUIRED" });
    expect(await db.notification.count({ where: { aggregateId: order.id, eventType: "OrderProposalExpired", recipientOrganizationId: supplier.organizationId } })).toBe(1);
    expect(await db.orderManualReturn.count({ where: { supplierOrderId: order.id } })).toBe(0);
    const stale = await request.post(path, { headers: auth(buyer), data: { action: "ACCEPT", expectedVersion: persisted.version, proposalId: first.proposalId, idempotencyKey: randomUUID() } });
    expect(stale.status()).toBe(409);
    const saved = await request.get(path, { headers: auth(buyer) });
    expect(saved.status()).toBe(200);
    expect(orderProposalsResponseSchema.parse(await saved.json())).toMatchObject({ canAccept: false, proposals: [{ id: first.proposalId, status: "EXPIRED" }] });

    for (const [cabinet, active] of [["clinic", page], ["supplier", supplierPage]] as const) {
      await active.reload();
      await expect(active.getByText("Срок предложения истёк", { exact: true })).toBeVisible();
      await expect(active.getByRole("button", { name: "Посмотреть изменения", exact: true })).toHaveCount(0);
      expect(await active.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await active.screenshot({ path: testInfo.outputPath(`expired-proposal-${cabinet}-390.png`), fullPage: true });
    }

    const second = await publish(persisted.version, "Повторно проверены остаток и условия самовывоза");
    expect(second.proposalId).not.toBe(first.proposalId);
    await page.reload();
    await page.getByRole("button", { name: "Посмотреть изменения", exact: true }).click();
    const accept = page.getByRole("button", { name: "Принять изменения", exact: true });
    await expect(accept).toBeEnabled();
    const action = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/proposals"));
    await accept.focus();
    await page.keyboard.press("Enter");
    expect((await action).status()).toBe(201);
    expect(orderProposalResultSchema.parse(await (await action).json()).proposalId).toBe(second.proposalId);
    const revisions = await db.orderProposal.findMany({ where: { supplierOrderId: order.id }, orderBy: { sequence: "asc" }, select: { status: true } });
    expect(revisions.map(revision => revision.status)).toEqual(["EXPIRED", "ACCEPTED"]);

    const agreed = await db.supplierOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(["CONFIRMED", "AWAITING_PAYMENT"]).toContain(agreed.status);
    const third = await publish(agreed.version, "Нужно уточнить количество перед оплатой", {
      ...proposal, lines: proposal.lines.map(line => ({ ...line, quantity: "1" })),
    });
    const thirdVersion = await db.orderProposal.findUniqueOrThrow({ where: { id: third.proposalId! } });
    await service().processOrder(order.id, thirdVersion.expiresAt);
    for (const active of [page, supplierPage]) {
      await active.reload();
      await expect(active.getByRole("heading", { name: "Срок предложения истёк", exact: true })).toBeVisible();
      await expect(active.getByRole("button", { name: "Перевод по счёту", exact: true })).toHaveCount(0);
    }
    const after = await db.supplierOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(after).toMatchObject({ status: agreed.status, paymentStatus: "UNPAID", proposalState: "REVIEW_REQUIRED" });
    expect(after.agreedProposalSnapshot).toEqual(agreed.agreedProposalSnapshot);
  } finally {
    await supplierContext.close();
    if (orderId) await db.notification.deleteMany({ where: { aggregateId: orderId } });
    await fixture.dispose();
  }
});
