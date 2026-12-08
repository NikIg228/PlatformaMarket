import { z } from 'zod';
import { cdekSandboxQuoteSchema } from './cdek-sandbox.js';

export const cartDeliveryStatusSchema = z.object({
  enabled: z.boolean(), mode: z.literal('sandbox'), eligible: z.boolean(),
  reason: z.string().nullable(), cartVersion: z.number().int().positive(),
}).strict();
export type CartDeliveryStatus = z.infer<typeof cartDeliveryStatusSchema>;

const shippingBoxSchema=z.object({unitsPerPackage:z.number().int().min(1).max(100),weight:z.number().int().min(1).max(100000),length:z.number().int().min(1).max(300),width:z.number().int().min(1).max(300),height:z.number().int().min(1).max(300)}).strict();

export const shippingPackageSchema = z.object({
  warehouseId: z.uuid(),
  fromCityCode: z.number().int().positive(),
  fromCityName: z.string().trim().min(2).max(100),
  unitsPerPackage: z.number().int().min(1).max(100),
  weight: z.number().int().min(1).max(100000),
  length: z.number().int().min(1).max(300),
  width: z.number().int().min(1).max(300),
  height: z.number().int().min(1).max(300),
  alternatives:z.array(shippingBoxSchema).max(9).optional(),
  enabled:z.boolean().optional(),
}).strict().refine(value=>new Set([value.unitsPerPackage,...(value.alternatives??[]).map(box=>box.unitsPerPackage)]).size===1+(value.alternatives?.length??0),{message:'Для каждого количества единиц задайте одну упаковку.'});
export const saveShippingPackageSchema = z.object({ expectedVersion: z.number().int().nonnegative(), package: shippingPackageSchema }).strict();
// Carrier-independent fields of an existing stored package; CDEK city codes are not required by other carriers.
export const transportPackageSchema = z.object({ ...shippingBoxSchema.shape,
  warehouseId: shippingPackageSchema.shape.warehouseId,
  alternatives: shippingPackageSchema.shape.alternatives,
  enabled: shippingPackageSchema.shape.enabled,
}).refine(value => new Set([value.unitsPerPackage, ...(value.alternatives ?? []).map(box => box.unitsPerPackage)]).size === 1 + (value.alternatives?.length ?? 0));
export type TransportPackage = z.infer<typeof transportPackageSchema>;
export const shippingPackageResultSchema = z.object({ version: z.number().int().nonnegative(), package: shippingPackageSchema.nullable() }).strict();
export const cartDeliveryInputSchema = z.object({
  offerIds:z.array(z.uuid()).min(1).max(1000).optional(),
  expectedVersion: z.number().int().positive(),
  toCityCode: z.number().int().positive(),
  destination: z.string().trim().min(5).max(2000),
  deliveryPoint: z.string().trim().min(1).max(40).optional(),
}).strict();
export const cartDeliveryQuoteSchema = cdekSandboxQuoteSchema.extend({
  offerIds:z.array(z.uuid()).optional(),
  id: z.uuid(), cartVersion: z.number().int().positive(), expiresAt: z.iso.datetime(),
  destination: z.string(), fromCityName: z.string(),
  packages: z.array(z.object({weight:z.number().int(),length:z.number().int(),width:z.number().int(),height:z.number().int()})),
});
export const cartDeliverySelectionSchema = z.object({ quoteId: z.uuid(), tariffCode: z.number().int().positive() }).strict();
export type ShippingPackage = z.infer<typeof shippingPackageSchema>;
export type SaveShippingPackage = z.infer<typeof saveShippingPackageSchema>;
export type ShippingPackageResult = z.infer<typeof shippingPackageResultSchema>;
export type CartDeliveryInput = z.infer<typeof cartDeliveryInputSchema>;
export type CartDeliveryQuote = z.infer<typeof cartDeliveryQuoteSchema>;
export type CartDeliverySelection = z.infer<typeof cartDeliverySelectionSchema>;
