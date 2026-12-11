import { expect, test, type APIResponse } from "@playwright/test";
import { offerComparisonResponseSchema } from "@marketplace/schemas";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("offer comparison selects the requested variant, buyer and city before exposing prices and availability", async ({ request }) => {
  const fixture = await offerPromotionFixture();
  const { db, buyer, supplier, main, gift } = fixture;
  const authenticated = `/api/marketplace/products/${main.productId}/compare`;
  const publicPath = `/api/catalog/products/${main.productId}/compare`;
  const headers = { authorization: `Bearer ${buyer.accessToken}` };
  const read = async (response: APIResponse) => {
    expect(response.status(), await response.text()).toBe(200);
    return offerComparisonResponseSchema.parse(await response.json());
  };
  try {
    const [allowedCity, otherCity] = await db.city.findMany({ take: 2, orderBy: { id: "asc" }, select: { id: true } });
    const mainOffer = await db.supplierOffer.findUniqueOrThrow({ where: { id: main.id } });
    const privateOffer = await db.supplierOffer.findUniqueOrThrow({ where: { id: gift.id } });
    const variantId = privateOffer.productVariantId;
    await db.productVariant.update({ where: { id: variantId }, data: { productId: main.productId } });
    await db.warehouse.updateMany({ where: { supplierOrganizationId: supplier.organizationId }, data: { cityId: allowedCity!.id } });
    await db.offerPublication.update({ where: { offerId: gift.id }, data: {
      status: "RESTRICTED", allowedBuyerIds: [buyer.organizationId], allowedCityIds: [allowedCity!.id],
    } });
    await db.contractPrice.create({ data: { supplierOrganizationId: supplier.organizationId, buyerOrganizationId: buyer.organizationId,
      offerId: gift.id, productVariantId: variantId, amountMinor: 62000, currency: "KZT", validFrom: new Date(Date.now() - 60_000) } });
    const query = { quantity: 1, cityId: allowedCity!.id, buyerOrganizationId: buyer.organizationId };
    const guest = await read(await request.get(publicPath, { params: query }));
    expect(guest.offers.map(offer => offer.offerId)).toEqual([main.id]);
    expect(guest.offers[0]).toMatchObject({ variantId: mainOffer.productVariantId, price: { source: "BASE", amountMinor: "100000" } });
    const publicVariant = await read(await request.get(publicPath, { params: { ...query, variantId } }));
    expect(publicVariant.offers).toHaveLength(0);
    const clinic = await read(await request.get(authenticated, { headers, params: { ...query, variantId } }));
    expect(clinic.selectedVariantId).toBe(variantId);
    expect(clinic.offers).toHaveLength(1);
    expect(clinic.offers[0]).toMatchObject({ offerId: gift.id, variantId, price: { source: "CONTRACT", amountMinor: "62000" },
      availability: [{ cityId: allowedCity!.id, quantityAvailable: "100" }] });
    const anotherCity = await read(await request.get(authenticated, { headers, params: { ...query, variantId, cityId: otherCity!.id } }));
    expect(anotherCity.offers).toHaveLength(0);
    const impersonation = await request.get(authenticated, { headers, params: { ...query, buyerOrganizationId: supplier.organizationId } });
    expect(impersonation.status()).toBe(403);
    await db.inventoryBalance.updateMany({ where: { offerId: gift.id }, data: { freshnessExpiresAt: new Date(Date.now() - 60_000) } });
    const stale = await read(await request.get(authenticated, { headers, params: { ...query, variantId } }));
    expect(stale.offers[0]).toMatchObject({ offerId: gift.id, availability: [], markers: { requiresConfirmation: true } });
  } finally {
    await fixture.dispose();
  }
});
