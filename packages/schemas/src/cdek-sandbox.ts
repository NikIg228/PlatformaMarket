import { z } from "zod";

export const cdekCityQuerySchema = z.object({ city: z.string().trim().min(2).max(100) }).strict();
export const cdekCitiesSchema = z.array(z.object({ code: z.number().int().positive(), city: z.string(), region: z.string() }));
export const cdekSandboxQuoteInputSchema = z.object({
  fromCityCode: z.number().int().positive(),
  toCityCode: z.number().int().positive(),
  fromAddress: z.string().trim().min(5).max(2000).optional(),
  toAddress: z.string().trim().min(5).max(2000).optional(),
  packages: z.array(z.object({
    weight: z.number().int().min(1).max(100000),
    length: z.number().int().min(1).max(300),
    width: z.number().int().min(1).max(300),
    height: z.number().int().min(1).max(300),
  }).strict()).min(1).max(20),
}).strict();
export const cdekSandboxQuoteSchema = z.object({
  mode: z.literal("sandbox"),
  payable: z.literal(false),
  calculatedAt: z.string().datetime(),
  currency: z.literal("KZT"),
  tariffs: z.array(z.object({
    code: z.number().int().positive(), name: z.string(),
    deliveryMode: z.number().int().min(1).max(4),
    amountMinor: z.string().regex(/^\d+$/),
    minDays: z.number().int().nonnegative(), maxDays: z.number().int().nonnegative(),
  })),
});
export const cdekSandboxStatusSchema = z.object({ enabled: z.boolean(), mode: z.literal("sandbox") });
export type CdekSandboxQuoteInput = z.infer<typeof cdekSandboxQuoteInputSchema>;
export type CdekSandboxQuote = z.infer<typeof cdekSandboxQuoteSchema>;
export type CdekCities = z.infer<typeof cdekCitiesSchema>;
export type CdekSandboxStatus = z.infer<typeof cdekSandboxStatusSchema>;

export const cdekPointsQuerySchema = z.object({ cityCode: z.coerce.number().int().positive(), purpose: z.enum(["send", "receive"]) }).strict();
export const cdekPointSchema = z.object({ code: z.string().min(1).max(40), name: z.string(), address: z.string(), cityCode: z.number().int().positive(), workTime: z.string() });
export const cdekPointsSchema = z.array(cdekPointSchema);
export const cdekSandboxBookingInputSchema = cdekSandboxQuoteInputSchema.extend({
  tariffCode: z.number().int().positive(), expectedAmountMinor: z.string().regex(/^\d+$/).max(12),
  shipmentPoint: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/), deliveryPoint: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
}).strict();
export const cdekSandboxShipmentSchema = z.object({
  id: z.uuid(), mode: z.literal("sandbox"), number: z.string(),
  state: z.enum(["CREATING", "UNKNOWN", "SUBMITTED", "REJECTED", "CANCEL_PENDING", "CANCEL_UNKNOWN", "CANCELLED"]),
  providerId: z.uuid().nullable(), trackingNumber: z.string().nullable(), providerStatus: z.string().nullable(),
  selection: z.object({ input: cdekSandboxBookingInputSchema, from: cdekPointSchema, to: cdekPointSchema, tariffName: z.string() }),
  updatedAt: z.string().datetime(),
});
export const cdekSandboxShipmentResultSchema = cdekSandboxShipmentSchema.nullable();
export type CdekPoint = z.infer<typeof cdekPointSchema>;
export type CdekSandboxBookingInput = z.infer<typeof cdekSandboxBookingInputSchema>;
export type CdekSandboxShipment = z.infer<typeof cdekSandboxShipmentSchema>;
