import { expect, test, type APIResponse } from "@playwright/test";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

async function created(response: APIResponse) {
  expect(response.status(), await response.text()).toBe(201);
  return response.json();
}

test("a product promotion keeps its nondefault offer and return context when the city changes", async ({ page, request }) => {
  const fixture = await offerPromotionFixture();
  const { db, supplier, operator, main, gift, key } = fixture;
  const name = `Акция на второй вариант ${key.slice(0, 8)}`;
  const advertisedSku = "V2-A10";
  const auth = (actor: typeof supplier) => ({ authorization: `Bearer ${actor.accessToken}` });
  try {
    const advertised = await db.supplierOffer.findUniqueOrThrow({ where: { id: gift.id } });
    await db.productVariant.update({ where: { id: advertised.productVariantId }, data: { productId: main.productId, sku: advertisedSku } });
    await db.offerPrice.updateMany({ where: { offerId: gift.id }, data: { amountMinor: 130_000 } });
    const draft = await created(await request.post("/api/promotions", { headers: auth(supplier), data: { idempotencyKey: `create-${key}`, terms: {
      offerId: gift.id, name, kind: "PERCENTAGE", percentageBasisPoints: 500, minimumQuantity: "1", quantityLimit: "30",
      startsAt: new Date(Date.now() - 60_000).toISOString(), endsAt: new Date(Date.now() + 86_400_000).toISOString(),
    } } }));
    const endpoint = `/api/promotions/${draft.id}/commands`;
    const submitted = await created(await request.post(endpoint, { headers: auth(supplier), data: {
      action: "SUBMIT", expectedVersion: draft.version, idempotencyKey: `submit-${key}`,
    } }));
    await created(await request.post(endpoint, { headers: auth(operator), data: {
      action: "APPROVE", expectedVersion: submitted.version, idempotencyKey: `approve-${key}`, reason: "Проверка ссылки на второй вариант",
    } }));
    const cities = await db.city.findMany({ where: { code: { in: ["ALMATY", "ASTANA"] } }, select: { id: true, code: true, nameRu: true } });
    const from = cities.find(city => city.code === "ALMATY")!, to = cities.find(city => city.code === "ASTANA")!;
    expect(from).toBeDefined();
    expect(to).toBeDefined();
    const back = `/catalog?q=market&lang=kk&deliveryCityId=${from.id}`;
    const current = new URLSearchParams({ offer: main.id, returnTo: back });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/products/${main.productId}?${current}`);
    const variant = page.getByRole("button", { name: `REF ${advertisedSku}`, exact: true });
    await expect(variant).toHaveAttribute("aria-pressed", "false");
    const campaign = page.locator("article").filter({ has: page.getByRole("heading", { name, exact: true }) });
    const link = campaign.getByRole("link", { name: "Выбрать предложение", exact: true });
    await expect(link).toHaveAttribute("href", new RegExp(`offer=${gift.id}`));
    await link.click();
    await expect(variant).toHaveAttribute("aria-pressed", "true");
    const returnTo = new URL(new URL(page.url()).searchParams.get("returnTo")!, page.url());
    expect(returnTo.pathname).toBe("/catalog");
    expect(Object.fromEntries(returnTo.searchParams)).toEqual({ q: "market", lang: "kk", deliveryCityId: from.id });
    await page.locator(`summary[aria-label="Город: ${from.nameRu}"]`).click();
    const picker = page.getByRole("combobox", { name: "Город доставки", exact: true });
    await picker.click();
    await page.getByRole("option", { name: to.nameRu, exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("returnTo")).toContain(to.id);
    expect(new URL(page.url()).searchParams.get("offer")).toBe(gift.id);
    await expect(variant).toHaveAttribute("aria-pressed", "true");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await fixture.dispose();
  }
});
