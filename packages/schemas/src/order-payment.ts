import { z } from "zod";

export const clinicPaymentMethodSchema = z.enum(["CORPORATE_CARD", "BANK_TRANSFER", "PERSONAL_CARD"]);
export const orderCardPaymentSchema = z.object({
  method: z.enum(["CORPORATE_CARD", "PERSONAL_CARD"]),
  expectedVersion: z.number().int().positive(),
  idempotencyKey: z.string().trim().min(8).max(160),
}).strict();
export const orderCardPaymentResultSchema = z.object({
  paymentIntentId: z.uuid(),
  method: z.enum(["CORPORATE_CARD", "PERSONAL_CARD"]),
  status: z.string(),
  checkoutUrl: z.url().nullable(),
});
export const orderPaymentOptionsSchema = z.object({
  orderId: z.uuid(), version: z.number().int().positive(),
  selectable: z.boolean(), reason: z.string().nullable(),
  methods: z.array(z.object({ method: clinicPaymentMethodSchema, available: z.boolean(), reason: z.string().nullable() })),
  cardPayment: orderCardPaymentResultSchema.nullable(),
  declinedCardPaymentId: z.uuid().optional(),
});
export type ClinicPaymentMethod = z.infer<typeof clinicPaymentMethodSchema>;
export type OrderCardPaymentInput = z.infer<typeof orderCardPaymentSchema>;
export type OrderCardPaymentResult = z.infer<typeof orderCardPaymentResultSchema>;
export type OrderPaymentOptions = z.infer<typeof orderPaymentOptionsSchema>;
