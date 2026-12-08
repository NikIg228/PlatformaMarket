import {describe,it,expect} from 'vitest';
import {canSubmitPurchase} from './purchase-submit';
describe('purchase submission guard',()=>{
  const ready={status:'DRAFT',hasCheckout:false,busy:false,changed:false,version:3,validatedVersion:3,canCheckout:true,requiresAcceptance:false,pending:false};
  it('requires the displayed version and explicit acceptance, including Enter submissions',()=>{
    expect(canSubmitPurchase(ready)).toBe(true);
    expect(canSubmitPurchase({...ready,status:'ACTIVE'})).toBe(true);
    for(const difference of [{changed:true},{validatedVersion:2},{canCheckout:false},{requiresAcceptance:true},{status:'CHECKED_OUT'},{status:'ABANDONED'},{hasCheckout:true},{busy:true}])expect(canSubmitPurchase({...ready,...difference})).toBe(false);
  });
  it('allows reconciliation with a frozen pending request, but never a second checkout',()=>{
    expect(canSubmitPurchase({...ready,pending:true,validatedVersion:2})).toBe(true);
    expect(canSubmitPurchase({...ready,pending:true,hasCheckout:true})).toBe(false);
  });
});
