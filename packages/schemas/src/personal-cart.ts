import { z } from "zod";
import { cartLineSnapshotSchema } from "./core/cart.js";
import { orderQuantitySchema } from "./order-quantity.js";

export const personalCartAccountSchema = z.object({ id: z.uuid(), displayName: z.string(), sessionId: z.uuid() }).strict();
export const personalCartCreateSchema = z.object({ expectedAccountId: z.uuid() }).strict();
export const personalCartVersionSchema = personalCartCreateSchema.extend({ expectedVersion: z.number().int().positive() });
export const personalCartAddSchema = personalCartVersionSchema.extend({ offerId: z.uuid(), quantity: orderQuantitySchema });
export const personalCartUpdateSchema = personalCartVersionSchema.extend({ quantity: orderQuantitySchema });
export const personalCartRepriceSchema = personalCartVersionSchema.extend({
  acceptedItems: z.array(z.object({ cartItemId: z.uuid(), snapshot: cartLineSnapshotSchema }).strict()).min(1).max(500),
}).refine(value => new Set(value.acceptedItems.map(item => item.cartItemId)).size === value.acceptedItems.length,
  { path: ["acceptedItems"], message: "Позиции корзины не должны повторяться" });

export const personalCartSchema = z.object({
  id: z.uuid(), ownerUserId: z.uuid(), mode: z.literal("PERSONAL"), currency: z.literal("KZT"),
  version: z.number().int().positive(), items: z.array(z.object({
    id: z.uuid(), offerId: z.uuid(), name: z.string(), supplierName: z.string(), snapshot: cartLineSnapshotSchema,
  })), totalAmountMinor: z.string().regex(/^\d+$/), checkoutAvailable: z.literal(false),
});
export const personalCartValidationSchema = z.object({
  cartId: z.uuid(), cartVersion: z.number().int().positive(), checkoutAvailable: z.literal(false),
  items: z.array(z.object({
    cartItemId: z.uuid(), previous: cartLineSnapshotSchema, current: cartLineSnapshotSchema.nullable(),
    changes: z.array(z.enum(["PRICE", "STOCK", "AVAILABILITY", "OFFER_RULES"])),
    requiresAcceptance: z.boolean(), message: z.string().nullable(),
  })),
});

export type PersonalCartAccount = z.infer<typeof personalCartAccountSchema>;
export type PersonalCart = z.infer<typeof personalCartSchema>;
export type PersonalCartAdd = z.infer<typeof personalCartAddSchema>;
export type PersonalCartUpdate = z.infer<typeof personalCartUpdateSchema>;
export type PersonalCartVersion = z.infer<typeof personalCartVersionSchema>;
export type PersonalCartReprice = z.infer<typeof personalCartRepriceSchema>;
export type PersonalCartValidation = z.infer<typeof personalCartValidationSchema>;
