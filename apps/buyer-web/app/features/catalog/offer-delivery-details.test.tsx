import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { deliveryTotal, offerDeliveryOptions, OfferDeliveryDetails } from "./offer-delivery-details";
import type { SupplierOffer } from "./supplier-offers";

const offer: SupplierOffer = {
  id: "offer", supplier: { name: "Поставщик" }, currency: "KZT",
  available: true, priceMinor: "100001",
  delivery: [{
    method: "SUPPLIER_CITY", priceType: "FREE_FROM_AMOUNT",
    fixedAmountMinor: "50000", freeFromAmountMinor: "200000",
    minLeadTimeHours: null, maxLeadTimeHours: null,
  }],
};

describe("OfferDeliveryDetails", () => {
  it("handles fractional subtotals and uses published delivery terms", () => {
    const [option] = offerDeliveryOptions(offer, "150001.50", false);
    expect(option).toMatchObject({ method: "SUPPLIER", amount: "50000" });
    expect(deliveryTotal("150001.50", option?.amount)).toBe("200001.50");
    expect(offerDeliveryOptions(offer, "200000", false)[0]?.amount).toBe("0");
  });

  it("does not show a combined estimate when the delivery currency differs", () => {
    const delivery = offer.delivery!.map(option => ({ ...option, currency: "USD" }));
    const [option] = offerDeliveryOptions({ ...offer, delivery }, "100001", false);
    expect(option?.amount).toBeNull();
    expect(deliveryTotal("100001", option?.amount)).toBeNull();
  });

  it("only adds synthetic carrier quotes in the demo mode", () => {
    expect(offerDeliveryOptions(offer, "100001", false).map(option => option.method)).toEqual(["SUPPLIER"]);
    expect(offerDeliveryOptions(offer, "100001", true)).toContainEqual({ method: "JANAPOST", amount: "100000", leadTime: "2–4 дня" });
    expect(offerDeliveryOptions({ ...offer, deliveryMethods: ["CDEK"] }, "100001", false)[0]?.amount).toBeNull();
    const html = renderToStaticMarkup(<OfferDeliveryDetails offer={offer} quantity="1" total="100001" />);
    expect(html).toContain("Рассчитать доставку");
    expect(html).not.toContain("Способы получения");
  });
});
