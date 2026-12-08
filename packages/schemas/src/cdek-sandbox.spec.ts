import { describe, expect, it } from "vitest";
import { cdekCityQuerySchema, cdekSandboxQuoteInputSchema, cdekSandboxQuoteSchema, cdekSandboxBookingInputSchema, cdekPointsQuerySchema } from "./cdek-sandbox";
describe("CDEK public contract", () => {
  const input = { fromCityCode: 4756, toCityCode: 7669, packages: [{ weight: 1000, length: 20, width: 20, height: 10 }] };
  it("accepts explicit parcel units and rejects server configuration injection", () => {
    expect(cdekSandboxQuoteInputSchema.safeParse(input).success).toBe(true);
    expect(cdekSandboxQuoteInputSchema.safeParse({ ...input, baseUrl: "https://api.cdek.ru" }).success).toBe(false);
  });
  it.each([0, -1, 0.5, 100001, Infinity])("rejects invalid gram weight %s", weight => {
    expect(cdekSandboxQuoteInputSchema.safeParse({ ...input, packages: [{ ...input.packages[0], weight }] }).success).toBe(false);
  });
  it("bounds empty and oversized searches", () => {
    expect(cdekCityQuerySchema.safeParse({ city: " " }).success).toBe(false);
    expect(cdekCityQuerySchema.safeParse({ city: "a".repeat(101) }).success).toBe(false);
  });
  it("cannot represent a payable sandbox result", () => {
    const result = { mode: "sandbox", payable: false, currency: "KZT", calculatedAt: new Date().toISOString(), tariffs: [] };
    expect(cdekSandboxQuoteSchema.safeParse(result).success).toBe(true);
    expect(cdekSandboxQuoteSchema.safeParse({ ...result, payable: true }).success).toBe(false);
  });
  it("does not accept real contacts, an external UUID or arbitrary point paths", () => {
    const booking={...input,tariffCode:136,expectedAmountMinor:"10000",shipmentPoint:"ALM1",deliveryPoint:"KAR1"};
    expect(cdekSandboxBookingInputSchema.safeParse(booking).success).toBe(true);
    expect(cdekSandboxBookingInputSchema.safeParse({...booking,recipient:{name:"Real person"}}).success).toBe(false);
    expect(cdekSandboxBookingInputSchema.safeParse({...booking,providerId:"external"}).success).toBe(false);
    expect(cdekSandboxBookingInputSchema.safeParse({...booking,deliveryPoint:"../orders"}).success).toBe(false);
  });
  it("validates point city and direction", () => {
    expect(cdekPointsQuerySchema.parse({cityCode:"4756",purpose:"send"}).cityCode).toBe(4756);
    expect(cdekPointsQuerySchema.safeParse({cityCode:"-1",purpose:"send"}).success).toBe(false);
  });
});
