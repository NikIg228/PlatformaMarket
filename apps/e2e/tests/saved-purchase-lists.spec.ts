import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { cartResponseSchema, savedListsSchema } from "@marketplace/schemas";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("saved purchase lists are private to an active buyer workspace", async ({ request }) => {
  const fixture = await offerPromotionFixture();
  const { db, buyer, supplier, operator, main } = fixture;
  const path = "/api/owner/saved-lists";
  const headers = (actor: { accessToken: string }) => ({ authorization: `Bearer ${actor.accessToken}` });
  let listId: string | undefined;
  try {
    const input = { name: "Тестовый список клиники", requestId: randomUUID() };
    const [created, retry] = await Promise.all([input, input].map(data => request.post(path, { headers: headers(buyer), data })));
    expect(created.status(), await created.text()).toBe(201);
    listId = (await created.json()).id as string;
    expect(retry.status()).toBe(201);
    expect((await retry.json()).id).toBe(listId);
    const changed = await request.post(path, { headers: headers(buyer), data: { ...input, name: "Другой список" } });
    expect(changed.status()).toBe(409);
    expect(await db.savedList.count({ where: { organizationId: buyer.organizationId } })).toBe(1);
    const itemPath = `${path}/${listId}/items`;
    const item = { offerId: main.id, quantity: 3 };
    const saved = await request.post(itemPath, { headers: headers(buyer), data: item });
    expect(saved.status(), await saved.text()).toBe(201);
    const repeated = await request.post(itemPath, { headers: headers(buyer), data: item });
    expect(repeated.status()).toBe(201);
    const firstId = (await saved.json()).id as string;
    expect((await repeated.json()).id).toBe(firstId);
    expect(await db.savedListItem.count({ where: { listId } })).toBe(1);

    for (const other of [supplier, operator]) {
      expect((await request.get(path, { headers: headers(other) })).status()).toBe(403);
    }
    await db.offerPublication.update({ where: { offerId: main.id }, data: { allowedBuyerIds: [supplier.organizationId] } });
    expect((await request.post(itemPath, { headers: headers(buyer), data: item })).status()).toBe(404);
    const hiddenOffer = await request.get(path, { headers: headers(buyer) });
    expect(hiddenOffer.status()).toBe(200);
    expect((await hiddenOffer.json())[0].items[0]).toMatchObject({ id: firstId, offer: null });
    // A different clinic may use the same permissions, but cannot access this list.
    const other = await offerPromotionFixture();
    try {
      const hidden = await request.get(path, { headers: headers(other.buyer) });
      expect(hidden.status()).toBe(200);
      expect(await hidden.json()).toEqual([]);
      expect((await request.post(itemPath, { headers: headers(other.buyer), data: item })).status()).toBe(404);
      expect((await request.delete(`${itemPath}/${firstId}`, { headers: headers(other.buyer) })).status()).toBe(404);
    } finally {
      await other.dispose();
    }

    await db.organizationMembership.updateMany({
      where: { userId: buyer.userId, organizationId: buyer.organizationId }, data: { status: "REVOKED" },
    });
    expect((await request.get(path, { headers: headers(buyer) })).status()).toBe(403);
    expect(await db.savedListItem.count({ where: { listId } })).toBe(1);
  } finally {
    if (listId) {
      await db.savedListItem.deleteMany({ where: { listId } });
      await db.savedList.delete({ where: { id: listId } });
    }
    await fixture.dispose();
  }
});

test("the clinic saves a cart position and reviews the current purchase price on mobile", async ({ page, request }, testInfo) => {
  const fixture = await offerPromotionFixture();
  const { db, buyer, main } = fixture;
  const headers = { authorization: `Bearer ${buyer.accessToken}` };
  try {
    const created = await request.post(`/api/buyers/${buyer.organizationId}/carts`, { headers, data: { currency: "KZT" } });
    expect(created.status(), await created.text()).toBe(201);
    const cart = cartResponseSchema.parse(await created.json());
    const item = await request.post(`/api/carts/${cart.id}/items`, { headers, data: { offerId: main.id, quantity: 3 } });
    expect(item.status(), await item.text()).toBe(201);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(session => sessionStorage.setItem("dentmarket:buyer-session", JSON.stringify(session)), buyer);
    await page.goto("/clinic/cart");
    await page.getByRole("link", { name: "Списки закупок" }).click();
    await expect(page.getByRole("heading", { name: "Списки закупок", exact: true })).toBeVisible();
    await expect(page.getByText("Списков пока нет", { exact: true })).toBeVisible();
    await page.getByRole("textbox", { name: "Название нового списка" }).fill("Расходники клиники");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Расходники клиники", exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Позиция из корзины" })).toHaveText(new RegExp(`${main.name}.*3`));
    const save = page.getByRole("button", { name: "Сохранить позицию", exact: true });
    await save.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText(main.name, { exact: true })).toBeVisible();
    let saved = savedListsSchema.parse(await (await request.get("/api/owner/saved-lists", { headers })).json());
    expect(saved[0]?.items).toMatchObject([{ offerId: main.id, quantity: "3" }]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("saved-purchase-list-390.png"), fullPage: true });

    await db.offerPrice.updateMany({ where: { offerId: main.id }, data: { amountMinor: 120000 } });
    await db.inventoryBalance.updateMany({ where: { offerId: main.id }, data: { quantityOnHand: 0, quantityAvailable: 0 } });
    const buy = page.getByRole("button", { name: "Проверить и оформить", exact: true });
    await buy.click();
    await expect(page.getByText("Покупка пока недоступна. Проверьте наличие и условия предложения.")).toBeVisible();
    expect(await db.cart.count({ where: { buyerOrganizationId: buyer.organizationId, status: "DRAFT" } })).toBe(0);
    await db.inventoryBalance.updateMany({ where: { offerId: main.id }, data: { quantityOnHand: 100, quantityAvailable: 100 } });
    const draftWrite = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/purchase-drafts"));
    await buy.focus();
    await page.keyboard.press("Enter");
    const response = await draftWrite;
    expect(response.status()).toBe(201);
    const draft = cartResponseSchema.parse(await response.json());
    expect(draft.items).toMatchObject([{ offerId: main.id, quantity: "3", unitPriceMinor: "120000", totalPriceMinor: "360000" }]);
    await expect(page).toHaveURL(new RegExp(`/clinic/purchase/${draft.id}$`));
    await expect(page.getByRole("heading", { name: "Проверьте заказ", exact: true })).toBeVisible();
    await expect(page.getByText(/3\s?600,00\s?₸/).first()).toBeVisible();
    expect(await db.inventoryReservation.count({ where: { supplierOrganizationId: fixture.supplier.organizationId } })).toBe(0);

    await page.goto("/clinic/cart/lists");
    const remove = page.getByRole("button", { name: `Убрать из списка: ${main.name}`, exact: true });
    await remove.click();
    await expect(page.getByText("В списке пока нет товаров", { exact: true })).toBeVisible();
    saved = savedListsSchema.parse(await (await request.get("/api/owner/saved-lists", { headers })).json());
    expect(saved[0]?.items).toEqual([]);
    expect(await db.cartItem.count({ where: { cartId: cart.id } })).toBe(1);
  } finally {
    const lists = await db.savedList.findMany({ where: { organizationId: buyer.organizationId }, select: { id: true } });
    await db.savedListItem.deleteMany({ where: { listId: { in: lists.map(list => list.id) } } });
    await db.savedList.deleteMany({ where: { organizationId: buyer.organizationId } });
    await fixture.dispose();
  }
});
