import {z} from 'zod';

export const deliveryChoiceSchema=z.enum(['PICKUP','SUPPLIER','CDEK']);
export const supplierDeliveryPolicySchema=z.object({
  methods:z.array(deliveryChoiceSchema).max(3).refine(x=>new Set(x).size===x.length,'Способы не должны повторяться'),
  pickupHours:z.string().trim().max(500),
  supplierTerms:z.string().trim().max(2000),
  yandexEnabled:z.boolean().optional(),
}).strict();
export const saveSupplierDeliveryPolicySchema=z.object({expectedVersion:z.number().int().nonnegative(),policy:supplierDeliveryPolicySchema}).strict();
export const supplierDeliveryPolicyResultSchema=z.object({version:z.number().int().nonnegative(),policy:supplierDeliveryPolicySchema.nullable()}).strict();
export const offerDeliveryAvailabilitySchema=z.object({
  offerId:z.uuid(),supplierOrganizationId:z.uuid(),name:z.string(),
  methods:z.array(deliveryChoiceSchema),
  cdekReason:z.string().nullable(),
  yandexEstimate:z.object({ready:z.boolean(),reason:z.string().nullable()}).optional(),
  warehouseId:z.uuid().nullable(),
  pickupAddress:z.string().nullable(),
  pickupHours:z.string(),supplierTerms:z.string(),
}).strict();
export const supplierDeliveryReadinessSchema=z.object({total:z.number().int(),ready:z.number().int(),items:z.array(offerDeliveryAvailabilitySchema)}).strict();
export const cartDeliveryAvailabilitySchema=z.object({cartVersion:z.number().int().positive(),common:z.array(deliveryChoiceSchema),items:z.array(offerDeliveryAvailabilitySchema)}).strict();
export type CartDeliveryAvailability=z.infer<typeof cartDeliveryAvailabilitySchema>;
export type DeliveryChoice=z.infer<typeof deliveryChoiceSchema>;
export type SupplierDeliveryPolicy=z.infer<typeof supplierDeliveryPolicySchema>;
export type SaveSupplierDeliveryPolicy=z.infer<typeof saveSupplierDeliveryPolicySchema>;
export type SupplierDeliveryPolicyResult=z.infer<typeof supplierDeliveryPolicyResultSchema>;
export type OfferDeliveryAvailability=z.infer<typeof offerDeliveryAvailabilitySchema>;
export type SupplierDeliveryReadiness=z.infer<typeof supplierDeliveryReadinessSchema>;
