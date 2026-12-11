import { expect, test, type APIResponse } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { cartResponseSchema, cartValidationResponseSchema } from "@marketplace/schemas";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("quantity tier creation serializes overlapping ranges on an offer", async ({ request }) => {
  const f = await offerPromotionFixture();
  const { db, supplier, buyer, main } = f;
  const offerPath = `/api/suppliers/${supplier.organizationId}/offers/${main.id}`;
  const bearer = (actor: { accessToken: string }) => ({ authorization: `Bearer ${actor.accessToken}` });
  try {
    const role = await db.role.findFirstOrThrow({ where: { organizationId: supplier.organizationId } });
    const pricing = await db.permission.findUniqueOrThrow({ where: { code: "pricing.manage" } });
    await db.rolePermission.create({ data: { roleId: role.id, permissionId: pricing.id } });
    const tier = { minimumQuantity: 10, maximumQuantity: 20, unitPriceMinor: 90000, currency: "KZT" };
    const create = (data: typeof tier) => request.post(`${offerPath}/price-tiers`, { headers: bearer(supplier), data });
    expect((await request.post(`${offerPath}/price-tiers`, { headers: bearer(buyer), data: tier })).status()).toBe(403);
    let writes: Promise<APIResponse>[] = [];
    try {
      await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "SupplierOffer" WHERE id = ${main.id}::uuid FOR UPDATE`;
        writes = [create(tier), create({ ...tier, minimumQuantity: 12, maximumQuantity: 22, unitPriceMinor: 85000 })];
        await expect.poll(async () => {
          const [row] = await db.$queryRaw<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND
            (query LIKE 'INSERT INTO %"OfferPriceTier"%' OR query LIKE '%"SupplierOffer"%FOR UPDATE%')`;
          return row!.count;
        }).toBe(2);
      }, { timeout: 20000 });
      const replies = await Promise.all(writes);
      expect(replies.map(reply => reply.status()).sort()).toEqual([201, 409]);
    } finally {
      await Promise.allSettled(writes);
    }
    expect(await db.offerPriceTier.count({ where: { offerId: main.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { entityId: main.id, action: "pricing.tier.created" } })).toBe(1);
    expect(await db.outboxEvent.count({ where: { aggregateId: main.id, eventType: "OfferPriceTierCreated" } })).toBe(1);
  } finally {
    await db.outboxEvent.deleteMany({ where: { aggregateId: main.id, eventType: "OfferPriceTierCreated" } });
    await f.dispose();
  }
});

test("a supplier tier prices every unit and a clinic accepts the new cart price", async ({ page, request }, testInfo) => {
  const f = await offerPromotionFixture();
  const { db, supplier, buyer, main } = f;
  const headers = { authorization: `Bearer ${buyer.accessToken}` };
  const add = async (quantity: number, draft: boolean) => {
    const response = await request.post(`/api/buyers/${buyer.organizationId}/${draft ? "purchase-drafts" : "carts"}`, {
      headers, data: draft ? { requestId: randomUUID(), offerId: main.id, quantity } : { currency: "KZT" },
    });
    expect(response.status(), await response.text()).toBe(201);
    const cart = cartResponseSchema.parse(await response.json());
    if (draft) return cart;
    const item = await request.post(`/api/carts/${cart.id}/items`, { headers, data: { offerId: main.id, quantity } });
    expect(item.status(), await item.text()).toBe(201);
    const updated = await request.get(`/api/carts/${cart.id}`, { headers });
    expect(updated.status(), await updated.text()).toBe(200);
    return cartResponseSchema.parse(await updated.json());
  };
  const checkout = (cartId: string, expectedVersion: number) => request.post(`/api/carts/${cartId}/checkout`, {
    headers, data: { expectedVersion, idempotencyKey: randomUUID() },
  });
  try {
    const role = await db.role.findFirstOrThrow({ where: { organizationId: supplier.organizationId } });
    const permissions = await db.permission.findMany({ where: { code: { in: ["pricing.manage", "catalog.offer.edit"] } } });
    await db.rolePermission.createMany({ data: permissions.map(permission => ({ roleId: role.id, permissionId: permission.id })) });

    const old = await add(10, false);
    const oldCheckout = await checkout(old.id, old.version);
    expect(oldCheckout.status(), await oldCheckout.text()).toBe(201);
    const order = await db.supplierOrder.findFirstOrThrow({ where: { checkoutId: (await oldCheckout.json()).id }, include: { items: true } });
    expect(order.items[0]?.unitPriceMinor.toFixed(0)).toBe("100000");
    const original = await add(10, false);
    expect(original.items[0]).toMatchObject({ priceSource: "BASE", totalPriceMinor: "1000000" });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(({ supplier, buyer }) => {
      sessionStorage.setItem("dentmarket:supplier-session", JSON.stringify(supplier));
      sessionStorage.setItem("dentmarket:buyer-session", JSON.stringify(buyer));
    }, { supplier, buyer });
    await page.goto("/supplier/products");
    await page.getByRole("button", { name: main.name, exact: true }).click();
    const panel = page.getByRole("dialog");
    const open = panel.getByRole("button", { name: "Цена от количества", exact: true });
    await open.click();
    await panel.getByRole("textbox", { name: "От какого количества" }).fill("10");
    await panel.getByRole("textbox", { name: "До какого количества" }).fill("20");
    await panel.getByRole("textbox", { name: "Цена за единицу, ₸" }).fill("900");
    await expect(panel.getByRole("status").filter({ hasText: "Сумма за 10 ед." })).toContainText(/9\s?000,00\s?₸/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("supplier-tier-390.png"), fullPage: true });
    const save = panel.getByRole("button", { name: "Сохранить ступень" });
    const tierWrite = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/price-tiers"));
    await save.focus();
    await page.keyboard.press("Enter");
    expect((await tierWrite).status()).toBe(201);
    await expect(page.getByText("Ступень цены сохранена.")).toBeVisible();
    await expect(open).toBeFocused();
    await open.click();
    await expect(panel.getByText(/900,00\s?₸ за единицу/)).toBeVisible();

    for (const [quantity, priceSource, unitPriceMinor, totalPriceMinor] of [
      [9, "BASE", "100000", "900000"],
      [10, "TIER", "90000", "900000"],
      [12, "TIER", "90000", "1080000"],
      [21, "BASE", "100000", "2100000"],
    ] as const) {
      expect((await add(quantity, true)).items[0]).toMatchObject({ priceSource, unitPriceMinor, totalPriceMinor });
    }
    const rejected = await checkout(original.id, original.version);
    expect(rejected.status(), await rejected.text()).toBe(409);
    const validated = await request.post(`/api/carts/${original.id}/validate`, { headers, data: {} });
    expect(validated.status()).toBe(200);
    const validation = cartValidationResponseSchema.parse(await validated.json());
    const line = validation.items[0]!;
    expect(validation.requiresAcceptance).toBe(true);
    expect(line).toMatchObject({ requiresAcceptance: true, previous: { totalPriceMinor: "1000000" }, current: { totalPriceMinor: "900000" } });
    await page.goto("/clinic/cart");
    const buy = page.getByRole("button", { name: "Оформить заказ", exact: true });
    await expect(buy).toBeDisabled();
    const accept = page.getByRole("button", { name: "Принять изменения", exact: true });
    await expect(accept).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath("clinic-tier-consent-390.png"), fullPage: true });
    const reprice = page.waitForResponse(response => response.url().endsWith(`/carts/${original.id}/reprice`));
    await accept.focus();
    await page.keyboard.press("Enter");
    const changed = await reprice;
    expect(changed.status(), await changed.text()).toBe(201);
    const accepted = cartResponseSchema.parse(await changed.json());
    expect(accepted.items[0]).toMatchObject({ priceSource: "TIER", totalPriceMinor: "900000" });
    await page.getByRole("checkbox", { name: /^Подтверждаю покупку от организации:/ }).check();
    await expect(buy).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await buy.click();
    await expect(page).toHaveURL(new RegExp(`/clinic/purchase/${accepted.id}$`));
    const nextCheckout = await checkout(accepted.id, accepted.version);
    expect(nextCheckout.status(), await nextCheckout.text()).toBe(201);
    const newOrder = await db.supplierOrder.findFirstOrThrow({ where: { checkoutId: (await nextCheckout.json()).id }, include: { items: true } });
    expect(newOrder.items[0]?.unitPriceMinor.toFixed(0)).toBe("90000");
    expect((await db.supplierOrderItem.findUniqueOrThrow({ where: { id: order.items[0]!.id } })).unitPriceMinor.toFixed(0)).toBe("100000");
  } finally {
    await db.outboxEvent.deleteMany({ where: { aggregateId: main.id, eventType: "OfferPriceTierCreated" } });
    await f.dispose();
  }
});
