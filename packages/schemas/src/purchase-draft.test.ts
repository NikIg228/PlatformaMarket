import {describe,it,expect} from 'vitest';
import {createPurchaseDraftSchema,purchaseDeliveryRequestSchema} from './purchase-draft';
describe('purchase draft contracts',()=>{
  it('requires a bounded meaningful address for supplier delivery, not a free-text price',()=>{
    expect(purchaseDeliveryRequestSchema.safeParse({method:'SUPPLIER',address:'  '}).success).toBe(false);
    expect(purchaseDeliveryRequestSchema.safeParse({method:'SUPPLIER',address:'Test address',amountMinor:'0'}).success).toBe(false);
    expect(purchaseDeliveryRequestSchema.parse({method:'PICKUP'})).toEqual({method:'PICKUP'});
  });
  it('rejects arbitrary tenant context and fractional precision beyond stock precision',()=>{
    const input={requestId:'27171aca-87e6-42ec-9b63-110dfb83a286',offerId:'37171aca-87e6-42ec-9b63-110dfb83a286',quantity:1};
    expect(createPurchaseDraftSchema.safeParse({...input,organizationId:'foreign'}).success).toBe(false);
    expect(createPurchaseDraftSchema.safeParse({...input,quantity:0.0000001}).success).toBe(false);
  });
});
