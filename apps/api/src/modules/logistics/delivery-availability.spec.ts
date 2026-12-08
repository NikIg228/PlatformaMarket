import {describe,it,expect,vi} from 'vitest';
import type {Prisma} from '@prisma/client';
import {offerDeliveryAvailability} from './delivery-availability';
import {SupplierDeliveryService} from './supplier-delivery.service';
import type {PrismaService} from '../../platform/prisma/prisma.service';
const id='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const warehouse={id,supplierOrganizationId:id,status:'ACTIVE',addressLine:'Алматы, Абая 1'};
const pack={warehouseId:id,fromCityCode:1,fromCityName:'Алматы',unitsPerPackage:1,weight:100,length:10,width:10,height:10};
function fixture(){
  const policies:unknown[]=[],packages:unknown[]=[];
  const offers=[{id,supplierOrganizationId:id,productVariant:{product:{canonicalName:'Товар'}},deliveryOptions:[{method:'PICKUP',warehouse,pickupInstructions:'10:00–18:00'}]}];
  const db={supplierOffer:{findMany:vi.fn(async()=>offers)},warehouse:{findMany:vi.fn(async()=>[warehouse])},supplierProfile:{findUnique:vi.fn(async()=>({organizationId:id}))},
    $queryRaw:vi.fn(async(query:Prisma.Sql|TemplateStringsArray)=>('sql' in query?query.sql:String(query)).includes('SupplierDeliverySettings')?policies:packages),
    $executeRaw:vi.fn(),$transaction:vi.fn(),auditLog:{create:vi.fn()},outboxEvent:{create:vi.fn()}};
  db.$transaction.mockImplementation((fn:(tx:unknown)=>unknown)=>fn(db));
  return {db,offers,policies,packages,client:db as unknown as PrismaService};
}
describe('delivery readiness and supplier settings',()=>{
  it('checks Yandex separately from CDEK city mapping and never makes its estimate payable',async()=>{
    const f=fixture();
    f.policies.push({supplierOrganizationId:id,version:1,policy:{methods:['PICKUP'],pickupHours:'',supplierTerms:'',yandexEnabled:true}});
    const {fromCityCode:_code,fromCityName:_name,...transport}=pack;
    f.packages.push({offerId:id,package:transport});
    expect((await offerDeliveryAvailability(f.client,[id]))[0].yandexEstimate?.ready).toBe(false);
    f.db.warehouse.findMany.mockResolvedValue([{...warehouse,latitude:43,longitude:76,geoStatus:'PENDING'}] as never);
    const result=(await offerDeliveryAvailability(f.client,[id]))[0];
    expect(result.yandexEstimate).toEqual({ready:true,reason:null});
    expect(result.methods).toEqual(['PICKUP']);
  });
  it('keeps ten unpacked offers purchasable by pickup while ninety are ready for CDEK',async()=>{
    const f=fixture();const original=f.offers[0];f.offers.length=0;
    for(let index=0;index<100;index++){
      const offerId=`00000000-0000-4000-8000-${String(index).padStart(12,'0')}`;
      f.offers.push({...original,id:offerId});
      if(index<90)f.packages.push({offerId,package:pack});
    }
    const result=await offerDeliveryAvailability(f.client,f.offers.map(x=>x.id));
    expect(result.filter(x=>x.methods.includes('CDEK'))).toHaveLength(90);
    expect(result.filter(x=>x.methods.includes('PICKUP'))).toHaveLength(100);
    expect(result.filter(x=>x.cdekReason==='Не заполнены вес и габариты упаковки')).toHaveLength(10);
  });
  it('preserves explicit pickup when packing is missing, and enables CDEK only with valid owned warehouse',async()=>{
    const f=fixture();
    expect((await offerDeliveryAvailability(f.client,[id]))[0]).toMatchObject({methods:['PICKUP'],cdekReason:'Не заполнены вес и габариты упаковки'});
    f.packages.push({offerId:id,package:pack});
    expect((await offerDeliveryAvailability(f.client,[id]))[0].methods).toEqual(['PICKUP','CDEK']);
    f.db.warehouse.findMany.mockResolvedValue([{...warehouse,supplierOrganizationId:other}]);
    expect((await offerDeliveryAvailability(f.client,[id]))[0].methods).toEqual(['PICKUP']);
  });
  it('honors supplier opt-out and invalid packing without failing the complete assortment',async()=>{
    const f=fixture();f.packages.push({offerId:id,package:pack});
    f.policies.push({supplierOrganizationId:id,version:1,policy:{methods:[],pickupHours:'',supplierTerms:''}});
    expect((await offerDeliveryAvailability(f.client,[id]))[0].methods).toEqual([]);
    f.policies.length=0;f.packages[0]={offerId:id,package:{...pack,weight:0}};
    expect((await offerDeliveryAvailability(f.client,[id]))[0].methods).toEqual(['PICKUP']);
  });
  it('scopes readiness to the authenticated supplier',async()=>{
    const f=fixture();const service=new SupplierDeliveryService(f.client);
    expect(await service.readiness(id)).toMatchObject({total:1,ready:0});
    expect(f.db.supplierOffer.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({supplierOrganizationId:id})}));
    f.db.supplierProfile.findUnique.mockResolvedValue(null as never);
    await expect(service.settings(other)).rejects.toThrow('Поставщик не найден');
  });
  it('rejects stale settings and records audit/outbox for committed updates',async()=>{
    const f=fixture();const service=new SupplierDeliveryService(f.client);
    const policy={methods:['PICKUP'] as const,pickupHours:'10:00–18:00',supplierTerms:''};
    const input={expectedVersion:0,policy:{...policy,methods:[...policy.methods]}};
    expect(await service.save(input,{organizationId:id,actorId:other})).toMatchObject({version:1});
    expect(f.db.auditLog.create).toHaveBeenCalledOnce();expect(f.db.outboxEvent.create).toHaveBeenCalledOnce();
    f.policies.push({supplierOrganizationId:id,version:1,policy});
    await expect(service.save(input,{organizationId:id,actorId:other})).rejects.toThrow('Настройки доставки изменились');
    expect(f.db.$executeRaw).toHaveBeenCalledTimes(1);
  });
});
