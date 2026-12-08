import {describe,it,expect,vi} from 'vitest';
import {Prisma} from '@prisma/client';
import {CommerceService} from './commerce.service';
vi.mock('../organizations/organization-profile.service',()=>({assertOrganizationProfileComplete:vi.fn()}));
const context={actorId:'actor',organizationId:'buyer'};
const input={requestId:'27171aca-87e6-42ec-9b63-110dfb83a286',offerId:'37171aca-87e6-42ec-9b63-110dfb83a286',quantity:2};
function fixture(){
  const tx={cart:{create:vi.fn()},auditLog:{create:vi.fn()}};
  const db={cart:{findUnique:vi.fn().mockResolvedValue(null)},$transaction:vi.fn(async (work:(t:typeof tx)=>unknown)=>work(tx))};
  const service=new CommerceService(db as never,{} as never,{} as never,{} as never,{} as never,{} as never);
  const internals=service as unknown as {assertBuyerAccess:()=>Promise<unknown>;resolveOffer:()=>Promise<unknown>;requireCart:()=>Promise<unknown>};
  const access=vi.spyOn(internals,'assertBuyerAccess').mockResolvedValue({});
  const resolve=vi.spyOn(internals,'resolveOffer').mockResolvedValue({decision:{currency:'KZT',amountMinor:'9007199254740993',source:'BASE'},total:new Prisma.Decimal('18014398509481986'),pricingSnapshot:{accepted:true}});
  vi.spyOn(internals,'requireCart').mockResolvedValue({id:'draft',status:'DRAFT'});
  return {tx,db,service,access,resolve,run:()=>service.createPurchaseDraft('buyer',input,context)};
}
describe('isolated purchase draft',()=>{
  it('creates an independent draft and priced line atomically without touching an active basket',async()=>{
    const {run,tx,db}=fixture();await run();
    expect(tx.cart.create).toHaveBeenCalledWith({data:expect.objectContaining({status:'DRAFT',buyerOrganizationId:'buyer',purchaseDraftRequest:input,items:{create:expect.objectContaining({unitPriceMinor:'9007199254740993',quantity:2})}})});
    expect(db.$transaction).toHaveBeenCalledTimes(1);expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
  });
  it('checks buyer authorization before looking up a draft',async()=>{
    const {run,access,db,resolve}=fixture();access.mockRejectedValue(new Error('tenant denied'));
    await expect(run()).rejects.toThrow('tenant denied');expect(db.cart.findUnique).not.toHaveBeenCalled();expect(resolve).not.toHaveBeenCalled();
  });
  it('replays without replacing edited quantities or repricing',async()=>{
    const {run,db,resolve}=fixture();db.cart.findUnique.mockResolvedValue({buyerOrganizationId:'buyer',createdById:'actor',purchaseDraftRequest:input});
    await expect(run()).resolves.toEqual({id:'draft',status:'DRAFT'});expect(resolve).not.toHaveBeenCalled();expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('rejects key reuse with another offer/quantity',async()=>{
    const {run,db}=fixture();db.cart.findUnique.mockResolvedValue({buyerOrganizationId:'buyer',createdById:'actor',purchaseDraftRequest:{...input,quantity:1}});
    await expect(run()).rejects.toThrow('different content');expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('does not report success after an audit failure',async()=>{
    const {run,tx}=fixture();tx.auditLog.create.mockRejectedValue(new Error('audit unavailable'));await expect(run()).rejects.toThrow('audit unavailable');
  });
});
