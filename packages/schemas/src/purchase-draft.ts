import {z} from 'zod';
import {orderQuantitySchema} from './order-quantity.js';
import {cartDeliverySelectionSchema, cartDeliveryQuoteSchema} from './cart-delivery.js';

export const createPurchaseDraftSchema=z.object({
  requestId:z.uuid(),
  offerId:z.uuid(),
  quantity:orderQuantitySchema,
}).strict();

export const purchaseDeliveryRequestSchema=z.discriminatedUnion('method',[
  z.object({method:z.literal('SUPPLIER'),address:z.string().trim().min(5).max(2000)}).strict(),
  z.object({method:z.literal('PICKUP')}).strict(),
  cartDeliverySelectionSchema.extend({method:z.literal('CDEK_SANDBOX'),snapshot:cartDeliveryQuoteSchema.optional(),shipments:z.array(cartDeliverySelectionSchema.extend({snapshot:cartDeliveryQuoteSchema})).optional()}).strict(),
]);
export type CreatePurchaseDraftRequest=z.infer<typeof createPurchaseDraftSchema>;
export type PurchaseDeliveryRequest=z.infer<typeof purchaseDeliveryRequestSchema>;
export const purchaseDeliveryPlanSchema=z.array(z.object({offerIds:z.array(z.uuid()).min(1).max(1000),request:purchaseDeliveryRequestSchema}).strict()).min(1).max(1000);
