import {describe,it,expect,vi} from 'vitest';
import {CommerceService} from './commerce.service';

function fixture(){
  const item={id:'item',offerId:'offer',quantity:'2',unitPriceMinor:'9007199254740993',totalPriceMinor:'18014398509481986',currency:'KZT',priceSource:'BASE',priceRuleId:null,pricingSnapshot:{quantity:'2'}};
  const cart={id:'cart',buyerOrganizationId:'buyer',version:3,status:'DRAFT',currency:'KZT',checkout:null,items:[item]};
  const tx={cart:{updateMany:vi.fn(async()=>({count:1})),create:vi.fn()},cartItem:{delete:vi.fn()},auditLog:{create:vi.fn()}};
  const db={cart:{findUnique:vi.fn(async()=>null)},$transaction:vi.fn(async(fn:(tx:unknown)=>unknown)=>fn(tx))};
  const service=new CommerceService(db as never,{} as never,{} as never,{} as never,{} as never,{} as never);
  const read=vi.spyOn(service as unknown as {requireCart:(id:string,actor:unknown)=>Promise<unknown>},'requireCart').mockImplementation(async id=>id==='cart'?cart:{id});
  const run=()=>service.postponeItem('cart','item',{expectedVersion:3},{organizationId:'buyer',actorId:'actor'});
  return {cart,item,tx,db,service,read,run};
}
describe('postpone cart position',()=>{
  it('keeps exact accepted terms in a draft and removes the source within one transaction',async()=>{
    const f=fixture();const result=await f.run();
    expect(f.tx.cart.create).toHaveBeenCalledWith({data:expect.objectContaining({id:result.id,buyerOrganizationId:'buyer',status:'DRAFT',items:{create:expect.objectContaining({offerId:'offer',quantity:'2',totalPriceMinor:'18014398509481986',pricingSnapshot:f.item.pricingSnapshot})}})});
    expect(f.tx.cartItem.delete).toHaveBeenCalledWith({where:{id:'item'}});
    expect(f.tx.auditLog.create).toHaveBeenCalledOnce();
  });
  it('replays a committed move without removing another position',async()=>{
    const f=fixture();f.db.cart.findUnique.mockResolvedValue({id:'saved'} as never);
    await f.run();expect(f.db.$transaction).not.toHaveBeenCalled();
  });
  it('rejects stale versions and a lost concurrent claim before creating a draft',async()=>{
    const f=fixture();f.cart.version=4;await expect(f.run()).rejects.toThrow();
    f.cart.version=3;f.tx.cart.updateMany.mockResolvedValue({count:0});await expect(f.run()).rejects.toThrow();
    expect(f.tx.cart.create).not.toHaveBeenCalled();expect(f.tx.cartItem.delete).not.toHaveBeenCalled();
  });
  it('authorizes the source before looking up any saved result',async()=>{
    const f=fixture();f.read.mockRejectedValue(new Error('foreign cart'));
    await expect(f.run()).rejects.toThrow('foreign cart');expect(f.db.cart.findUnique).not.toHaveBeenCalled();
  });
});
