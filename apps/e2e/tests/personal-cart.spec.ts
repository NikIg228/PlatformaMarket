import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { personalCartAccountSchema, personalCartSchema, personalCartValidationSchema } from "@marketplace/schemas";
import { passwordHash } from "../../api/src/modules/identity/password-codec";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("personal account adds a public offer, accepts fresh terms and keeps clinic purchasing isolated", async ({ page, browser, request, baseURL }, info) => {
  const f = await offerPromotionFixture();
  const { db, main, gift, buyer, supplier } = f;
  const cartUrl = "/api/auth/personal-cart";
  const userIds: string[] = [];
  const second = await browser.newContext({ baseURL });
  const password = `TestCart8-${f.key}`;
  try {
    const [a, b] = await Promise.all(["first", "second"].map(async tag => {
      const user = await db.user.create({ data: { email: `cart-${tag}-${f.key}@example.invalid`, displayName: `Покупатель ${tag}`,
        passwordHash: passwordHash(password), emailVerifiedAt: new Date() } });
      userIds.push(user.id);
      return user;
    }));
    const balance = await db.inventoryBalance.findFirstOrThrow({ where: { offerId: main.id }, include: { warehouse: true } });
    const city = await db.city.findFirstOrThrow({ where: { code: "ALMATY" } });
    await db.warehouse.update({ where: { id: balance.warehouseId }, data: { cityId: city.id } });
    await db.offerPublication.update({ where: { offerId: gift.id }, data: { status: "RESTRICTED", allowedBuyerIds: [buyer.organizationId] } });
    await db.contractPrice.create({ data: { supplierOrganizationId: supplier.organizationId, buyerOrganizationId: buyer.organizationId, offerId: main.id,
      productVariantId: balance.productVariantId, amountMinor: 32100, currency: "KZT", validFrom: new Date(Date.now() - 60_000) } });

    const guest = await request.get(`${cartUrl}/current`, { headers: { "x-user-id": a!.id, "x-session-id": randomUUID() } });
    expect(guest.status()).toBe(401);
    await page.goto(`/login?returnTo=${encodeURIComponent(`/products/${main.productId}`)}`);
    await page.getByLabel("Рабочий email").fill(a!.email!);
    await page.getByLabel(/^Пароль/).fill(password);
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/products/${main.productId}`));
    const identity = personalCartAccountSchema.parse(await (await page.request.get(`${cartUrl}/account`)).json());
    expect(identity.id).toBe(a!.id);
    const csrfCookie = (await page.context().cookies()).find(cookie => cookie.name === "mp_csrf");
    expect(csrfCookie).toBeDefined();
    const headers = { "x-csrf-token": csrfCookie!.value };
    const create = await page.request.post(cartUrl, { headers, data: { expectedAccountId: identity.id } });
    expect(create.status()).toBe(201);
    const blank = personalCartSchema.parse(await create.json());
    const repeatedCreate = await page.request.post(cartUrl, { headers, data: { expectedAccountId: identity.id } });
    expect((await repeatedCreate.json()).id).toBe(blank.id);
    const endpoint = `${cartUrl}/${blank.id}`;
    const personalLine = { expectedAccountId: identity.id, expectedVersion: blank.version, offerId: main.id, quantity: 1 };
    expect((await page.request.post(`${endpoint}/items`, { data: personalLine })).status()).toBe(401);
    expect((await page.request.post(`${endpoint}/items`, { headers, data: { ...personalLine, offerId: gift.id } })).status()).toBe(404);

    const offer = page.getByRole("article", { name: `Предложение: ${supplier.organizationDisplayName}` });
    await offer.getByRole("button", { name: "В корзину", exact: true }).click();
    await page.getByRole("link", { name: "Перейти в корзину" }).click();
    await expect(page.getByRole("heading", { name: "Личная корзина", exact: true })).toBeVisible();
    const read = async () => personalCartSchema.parse(await (await page.request.get(`${cartUrl}/current`)).json());
    const first = await read();
    expect(first.items).toHaveLength(1);
    expect(first.items[0]!.snapshot).toMatchObject({ source: "BASE", unitPriceMinor: "100000", quantity: "1" });
    expect((await page.request.post(`${endpoint}/items`, { headers, data: personalLine })).status()).toBe(409);

    const secondLogin = await second.request.post("/api/auth/login", { data: { email: b!.email!, password } });
    expect(secondLogin.status()).toBe(201);
    const secondCsrf = (await second.cookies()).find(cookie => cookie.name === "mp_csrf")!;
    expect((await second.request.get(endpoint)).status()).toBe(404);
    expect((await second.request.patch(`${endpoint}/items/${first.items[0]!.id}`, { headers: { "x-csrf-token": secondCsrf.value },
      data: { expectedAccountId: b!.id, expectedVersion: first.version, quantity: 2 } })).status()).toBe(404);
    expect((await second.request.post(cartUrl, { headers: { "x-csrf-token": secondCsrf.value }, data: { expectedAccountId: a!.id } })).status()).toBe(401);
    expect(await (await second.request.get(`${cartUrl}/current`)).json()).toBeNull();

    const price = await db.offerPrice.findFirstOrThrow({ where: { offerId: main.id, status: "ACTIVE" } });
    await db.offerPrice.update({ where: { id: price.id }, data: { amountMinor: 120000 } });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByText("Условия изменились", { exact: true })).toBeVisible();
    expect((await read()).totalAmountMinor).toBe("100000");
    const validated = personalCartValidationSchema.parse(await (await page.request.post(`${endpoint}/validate`)).json());
    expect(validated.items[0]!.current).toMatchObject({ unitPriceMinor: "120000" });
    const accept = page.getByRole("button", { name: "Принять показанные условия", exact: true });
    await accept.focus();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await read()).totalAmountMinor).toBe("120000");
    await page.goto("/personal/cart?lang=kk");
    await expect(page.getByRole("heading", { name: "Жеке себет", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: main.name, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("personal-cart-390-kk.png"), animations: "disabled" });

    const clinic = { authorization: `Bearer ${buyer.accessToken}` };
    expect((await request.get(`${cartUrl}/account`, { headers: clinic })).status()).toBe(401);
    expect((await request.post(`/api/carts/${blank.id}/checkout`, { headers: clinic, data: { idempotencyKey: randomUUID() } })).status()).toBe(404);
    const clinicCart = await request.post(`/api/buyers/${buyer.organizationId}/carts`, { headers: clinic, data: { currency: "KZT" } });
    expect(clinicCart.status()).toBe(201);
    const clinicLine = await request.post(`/api/carts/${(await clinicCart.json()).id}/items`, { headers: clinic, data: { offerId: main.id, quantity: 1 } });
    expect(clinicLine.status()).toBe(201);
    expect((await clinicLine.json()).unitPriceMinor).toBe("32100");
    const after = await db.inventoryBalance.findUniqueOrThrow({ where: { id: balance.id } });
    expect(after.quantityReserved.eq(balance.quantityReserved) && after.quantityAvailable.eq(balance.quantityAvailable)).toBe(true);
    expect(await db.checkout.count({ where: { buyerOrganizationId: buyer.organizationId } })).toBe(0);

    await db.authSession.update({ where: { id: identity.sessionId }, data: { status: "REVOKED", revokedAt: new Date() } });
    expect((await page.request.get(`${cartUrl}/current`)).status()).toBe(401);
    await page.reload();
    await expect(page.getByRole("heading", { name: main.name, exact: true })).toHaveCount(0);
  } finally {
    await second.close();
    const carts = await db.personalCart.findMany({ where: { ownerUserId: { in: userIds } }, select: { id: true } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: userIds } }, { entityType: "PersonalCart", entityId: { in: carts.map(cart => cart.id) } }] } });
    await db.personalCart.deleteMany({ where: { ownerUserId: { in: userIds } } });
    await db.authSession.deleteMany({ where: { userId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await f.dispose();
  }
});
