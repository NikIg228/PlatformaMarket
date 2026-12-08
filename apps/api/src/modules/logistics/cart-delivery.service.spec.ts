import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { CartDeliveryService } from './cart-delivery.service';
import type { PrismaService } from '../../platform/prisma/prisma.service';
import type { CdekSandboxAdapter } from './cdek-sandbox.adapter';
const id='11111111-1111-4111-8111-111111111111';
const pack={warehouseId:id,fromCityCode:1,fromCityName:'Алматы',unitsPerPackage:10,weight:1000,length:20,width:10,height:5};
const actor={organizationId:id,actorId:id};
const input={expectedVersion:1,toCityCode:2,destination:'Астана, улица 1'};
function fixture(){
  const item={offerId:id,quantity:new Prisma.Decimal(11),totalPriceMinor:new Prisma.Decimal(12345),pricingSnapshot:{},offer:{supplierOrganizationId:id,version:1,productVariant:{product:{canonicalName:'Товар'}}}};
  const cart={version:1,status:'DRAFT',currency:'KZT',items:[item]};
  const rows=[{offerId:id,version:1,package:pack}];
  let saved:unknown;
  const db={cart:{findFirst:vi.fn(async()=>cart)},supplierOffer:{findFirst:vi.fn(async()=>({id}))},warehouse:{findFirst:vi.fn(async()=>({id,version:1,addressLine:'Алматы, улица 2',cityId:id}))},
    $queryRaw:vi.fn(async(query:unknown)=>String(query).includes('CartDeliveryQuote')?[saved]:rows),$executeRaw:vi.fn(async(..._args:unknown[])=>1),$transaction:vi.fn(),auditLog:{create:vi.fn()},outboxEvent:{create:vi.fn()}};
  db.$transaction.mockImplementation(async(fn:(tx:unknown)=>unknown)=>fn(db));
  const cdek={enabled:()=>true,quote:vi.fn(async()=>({mode:'sandbox',payable:false,calculatedAt:new Date().toISOString(),currency:'KZT',tariffs:[{code:1,name:'Тариф',deliveryMode:1,amountMinor:'240000',minDays:2,maxDays:4}]})),cities:vi.fn()};
  const service=new CartDeliveryService(db as unknown as PrismaService,cdek as unknown as CdekSandboxAdapter);
  return {db,cdek,service,cart,item,rows,setSaved:(value:unknown)=>{saved=value;}};
}
describe('cart delivery quote boundary',()=>{
  it('rejects quote scopes containing a foreign offer before a carrier call',async()=>{
    const f=fixture();
    await expect(f.service.quote(id,{...input,offerIds:['22222222-2222-4222-8222-222222222222']},actor)).rejects.toThrow('Состав или условия');
    expect(f.cdek.quote).not.toHaveBeenCalled();
  });
  it('rejects incomplete and duplicate delivery plans before inventory changes',async()=>{
    const f=fixture();f.cart.version=2;
    await expect(f.service.preparePlan(f.db as never,id,[],actor,2)).rejects.toThrow('всех товаров');
    await expect(f.service.preparePlan(f.db as never,id,[{offerIds:[id,id],request:{method:'PICKUP'}}],actor,2)).rejects.toThrow('всех товаров');
    expect(f.db.$executeRaw).not.toHaveBeenCalled();
  });
  it('checks packing before offering delivery without calling the carrier',async()=>{
    const f=fixture();
    expect(await f.service.status(id,actor)).toMatchObject({eligible:true,cartVersion:1,reason:null});
    f.rows.splice(0);
    expect(await f.service.status(id,actor)).toMatchObject({eligible:false,reason:expect.stringContaining('упаковку')});
    expect(f.cdek.quote).not.toHaveBeenCalled();
  });
  it('does not hide tenant denial as unavailable delivery',async()=>{
    const f=fixture();f.db.cart.findFirst.mockResolvedValue(null as never);
    await expect(f.service.status(id,actor)).rejects.toThrow('Черновик не найден');
    expect(f.db.$queryRaw).not.toHaveBeenCalled();
  });
  it('does not advertise delivery when the integration or offer is disabled',async()=>{
    const f=fixture();f.cdek.enabled=()=>false;
    expect(await f.service.status(id,actor)).toMatchObject({enabled:false,eligible:false});
    expect(f.db.$queryRaw).not.toHaveBeenCalled();
    f.cdek.enabled=()=>true;
    f.rows[0].package={...pack,enabled:false} as typeof pack;
    expect(await f.service.status(id,actor)).toMatchObject({enabled:true,eligible:false,reason:expect.stringContaining('отключил')});
  });
  it('checks gifts, warehouse and parcel limits before requesting an address',async()=>{
    const f=fixture();f.item.quantity=new Prisma.Decimal(201);
    expect(await f.service.status(id,actor)).toMatchObject({eligible:false,reason:expect.stringContaining('20 мест')});
    f.item.quantity=new Prisma.Decimal(1);
    f.item.pricingSnapshot={promotion:{gift:{offerId:'22222222-2222-4222-8222-222222222222',quantity:'1'}}};
    expect(await f.service.status(id,actor)).toMatchObject({eligible:false,reason:expect.stringContaining('подарок')});
    f.item.pricingSnapshot={};f.db.warehouse.findFirst.mockResolvedValue(null as never);
    expect(await f.service.status(id,actor)).toMatchObject({eligible:false,reason:expect.stringContaining('склада')});
  });
  it('calculates from supplier packing; persists exact nonpayable quote',async()=>{
    const f=fixture();const quote=await f.service.quote(id,input,actor);
    expect(quote.payable).toBe(false);expect(quote.tariffs[0].amountMinor).toBe('240000');
    expect(f.cdek.quote).toHaveBeenCalledWith({fromCityCode:1,toCityCode:2,fromAddress:'Алматы, улица 2',toAddress:input.destination,packages:Array(2).fill({weight:1000,length:20,width:10,height:5})});
    expect(f.db.$executeRaw).toHaveBeenCalledOnce();
  });
  it('denies foreign carts before provider access',async()=>{
    const f=fixture();f.db.cart.findFirst.mockResolvedValue(null as never);
    await expect(f.service.quote(id,input,actor)).rejects.toThrow('Черновик не найден');expect(f.cdek.quote).not.toHaveBeenCalled();
    expect(f.db.cart.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:{id,buyerOrganizationId:id}}));
  });
  it('requires packing and does not fabricate provider prices',async()=>{
    const f=fixture();f.rows.splice(0);
    await expect(f.service.quote(id,input,actor)).rejects.toThrow('упаковку');expect(f.cdek.quote).not.toHaveBeenCalled();
  });
  it('rejects a quantity change while the provider is responding',async()=>{
    const f=fixture();f.cdek.quote.mockImplementationOnce(async()=>{f.cart.version++;return {mode:'sandbox',payable:false,calculatedAt:new Date().toISOString(),currency:'KZT',tariffs:[]};});
    await expect(f.service.quote(id,input,actor)).rejects.toThrow('Пересчитайте');expect(f.db.$executeRaw).not.toHaveBeenCalled();
  });
  it('rejects changed packing while the provider is responding',async()=>{
    const f=fixture();f.cdek.quote.mockImplementationOnce(async()=>{f.rows[0]={...f.rows[0],version:2};return {mode:'sandbox',payable:false,calculatedAt:new Date().toISOString(),currency:'KZT',tariffs:[]};});
    await expect(f.service.quote(id,input,actor)).rejects.toThrow('Пересчитайте');expect(f.db.$executeRaw).not.toHaveBeenCalled();
  });
  it('does not write a quote on a provider timeout',async()=>{
    const f=fixture();f.cdek.quote.mockRejectedValueOnce(new Error('timeout'));
    await expect(f.service.quote(id,input,actor)).rejects.toThrow('timeout');expect(f.db.$executeRaw).not.toHaveBeenCalled();
  });
  it('blocks an expired selection before checkout',async()=>{
    const f=fixture();f.db.$queryRaw.mockResolvedValueOnce([{expiresAt:new Date(0)}] as never);
    await expect(f.service.assertSelection(f.db as never,id,{quoteId:id,tariffCode:1},actor)).rejects.toThrow('Пересчитайте');
  });
  it('accepts JSONB key reordering after claiming the cart and rejects a forged tariff',async()=>{
    const f=fixture();const quote=await f.service.quote(id,input,actor);
    const call=f.db.$executeRaw.mock.calls[0];
    f.setSaved({fingerprint:call[4],input:{destination:input.destination,toCityCode:2,expectedVersion:1},quote,expiresAt:new Date(quote.expiresAt)});
    f.cart.version=2;
    expect((await f.service.assertSelection(f.db as never,id,{quoteId:quote.id,tariffCode:1},actor,2)).snapshot).toEqual(quote);
    await expect(f.service.assertSelection(f.db as never,id,{quoteId:quote.id,tariffCode:999},actor,2)).rejects.toThrow('Пересчитайте');
  });
});
