import {describe,it,expect,vi} from 'vitest';
import type {Prisma} from '@prisma/client';
import {CartDeliveryService} from './cart-delivery.service';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
function fixture(){
  const offers=[a,b].map(id=>({id,supplierOrganizationId:id,productVariant:{product:{canonicalName:id}},deliveryOptions:[{method:'PICKUP',warehouse:{id,status:'ACTIVE',supplierOrganizationId:id,addressLine:id}}]}));
  const cart={version:2,status:'ACTIVE',currency:'KZT',items:offers.map(offer=>({offerId:offer.id,offer,pricingSnapshot:{}}))};
  const db={cart:{findFirst:vi.fn(async()=>cart)},supplierOffer:{findMany:vi.fn(async()=>offers)},warehouse:{findMany:vi.fn(async()=>[])},$queryRaw:vi.fn(async(_query:Prisma.Sql)=>[])};
  return {offers,cart,db,service:new CartDeliveryService(db as never,{enabled:()=>true} as never)};
}
describe('delivery plan partition',()=>{
  it('keeps separate supplier requests without duplicating positions',async()=>{
    const f=fixture();const result=await f.service.preparePlan(f.db as never,a,[{offerIds:[a],request:{method:'PICKUP'}},{offerIds:[b],request:{method:'PICKUP'}}],{organizationId:a,actorId:a},2);
    expect([...result.requests.entries()]).toEqual([[a,{method:'PICKUP'}],[b,{method:'PICKUP'}]]);
    expect(result.warehouses.size).toBe(0);
  });
  it('rejects a group containing different suppliers and an unavailable selected method',async()=>{
    const f=fixture();
    await expect(f.service.preparePlan(f.db as never,a,[{offerIds:[a,b],request:{method:'PICKUP'}}],{organizationId:a,actorId:a},2)).rejects.toThrow('одному поставщику');
    await expect(f.service.preparePlan(f.db as never,a,[{offerIds:[a],request:{method:'SUPPLIER',address:'Адрес клиники'}},{offerIds:[b],request:{method:'PICKUP'}}],{organizationId:a,actorId:a},2)).rejects.toThrow('Способы получения изменились');
  });
  it('includes gift availability and rejects a stale cart version',async()=>{
    const f=fixture();f.cart.items[0].pricingSnapshot={promotion:{gift:{offerId:'33333333-3333-4333-8333-333333333333'}}};
    await expect(f.service.preparePlan(f.db as never,a,[{offerIds:[a],request:{method:'PICKUP'}},{offerIds:[b],request:{method:'PICKUP'}}],{organizationId:a,actorId:a},2)).rejects.toThrow('подарков');
    await expect(f.service.preparePlan(f.db as never,a,[],{organizationId:a,actorId:a},3)).rejects.toThrow();
  });
});
