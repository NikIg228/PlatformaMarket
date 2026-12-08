import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { cartDeliveryInputSchema, cartDeliveryQuoteSchema, shippingPackageSchema, type CartDeliveryInput, type CartDeliverySelection, type SaveShippingPackage, type ShippingPackage } from '@marketplace/schemas';
import { PrismaService } from '../../platform/prisma/prisma.service';
import { CdekSandboxAdapter } from './cdek-sandbox.adapter';
import { shippingParcels } from './cart-delivery-packing';
import {deliveryPolicies,offerDeliveryAvailability} from './delivery-availability';
import {supplierDeliveryPolicySchema,type DeliveryChoice} from '@marketplace/schemas';
import type {CheckoutCartRequest,PurchaseDeliveryRequest} from '@marketplace/schemas';

type Actor = {organizationId: string; actorId: string};
type Db = Prisma.TransactionClient;
type PackageRow = {offerId: string; version: number; package: ShippingPackage};
const stale = () => new ConflictException('Состав или условия доставки изменились. Пересчитайте доставку и выберите тариф заново.');

@Injectable()
export class CartDeliveryService {
  constructor(private readonly prisma: PrismaService, private readonly cdek: CdekSandboxAdapter) {}

  private async offer(offerId: string, actor: Actor) {
    const offer = await this.prisma.supplierOffer.findFirst({where:{id:offerId,supplierOrganizationId:actor.organizationId},select:{id:true}});
    if (!offer) throw new NotFoundException('Предложение не найдено.');
  }
  async packing(offerId: string, actor: Actor) {
    await this.offer(offerId, actor);
    const rows = await this.prisma.$queryRaw<PackageRow[]>`SELECT * FROM "SupplierShippingPackage" WHERE "offerId"=${offerId}::uuid AND "organizationId"=${actor.organizationId}::uuid`;
    return {version: rows[0]?.version ?? 0, package: rows[0] ? shippingPackageSchema.parse(rows[0].package) : null};
  }
  async savePacking(offerId: string, input: SaveShippingPackage, actor: Actor) {
    await this.offer(offerId, actor);
    return this.prisma.$transaction(async tx => {
      const warehouse = await tx.warehouse.findFirst({where:{id:input.package.warehouseId,supplierOrganizationId:actor.organizationId,status:'ACTIVE'},select:{id:true,addressLine:true}});
      if (!warehouse?.addressLine?.trim()) throw new ConflictException('Укажите адрес активного склада отправления.');
      const value = JSON.stringify(input.package);
      const rows = await tx.$queryRaw<PackageRow[]>`INSERT INTO "SupplierShippingPackage" ("offerId","organizationId","package")
        SELECT ${offerId}::uuid,${actor.organizationId}::uuid,${value}::jsonb WHERE ${input.expectedVersion}=0
        ON CONFLICT ("offerId") DO NOTHING RETURNING *`;
      if (!rows.length) {
        const updated = await tx.$queryRaw<PackageRow[]>`UPDATE "SupplierShippingPackage" SET "package"=${value}::jsonb,"version"="version"+1,"updatedAt"=CURRENT_TIMESTAMP
          WHERE "offerId"=${offerId}::uuid AND "organizationId"=${actor.organizationId}::uuid AND "version"=${input.expectedVersion} RETURNING *`;
        if (!updated.length) {
          const existing = await this.packing(offerId, actor);
          if (JSON.stringify(existing.package) === value) return existing;
          throw new ConflictException('Упаковка уже изменена. Обновите предложение перед сохранением.');
        }
        rows.push(updated[0]);
      }
      await tx.auditLog.create({data:{...actor,action:'supplier.shipping_package.saved',entityType:'SupplierOffer',entityId:offerId,after:input.package}});
      await tx.outboxEvent.create({data:{aggregateType:'SupplierOffer',aggregateId:offerId,eventType:'ShippingPackageChanged',payload:{offerId,version:rows[0].version}}});
      return {version:rows[0].version,package:shippingPackageSchema.parse(rows[0].package)};
    });
  }
  async cart(cartId: string, actor: Actor, db: Db = this.prisma) {
    const cart = await db.cart.findFirst({where:{id:cartId,buyerOrganizationId:actor.organizationId},include:{items:{orderBy:{id:'asc'},include:{offer:{select:{supplierOrganizationId:true,version:true,productVariant:{select:{product:{select:{canonicalName:true}}}}}}}}}});
    if (!cart) throw new NotFoundException('Черновик не найден.');
    return cart;
  }
  async cities(kind: 'cart'|'offer', id: string, city: string, actor: Actor) {
    if (kind === 'cart') await this.cart(id,actor); else await this.offer(id,actor);
    return this.cdek.cities(city);
  }
  async status(cartId: string, actor: Actor) {
    const cart = await this.cart(cartId,actor);
    const enabled = this.cdek.enabled();
    const base = {enabled,mode:'sandbox' as const,cartVersion:cart.version};
    if (!enabled) return {...base,eligible:false,reason:'Доставка СДЭК временно недоступна.'};
    try {
      if (!['DRAFT','ACTIVE'].includes(cart.status)) throw stale();
      await this.packingSource(cart,this.prisma);
      return {...base,eligible:true,reason:null};
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
      return {...base,eligible:false,reason:error.message};
    }
  }
  async availability(cartId:string,actor:Actor){
    const cart=await this.cart(cartId,actor);
    const ids=cart.items.flatMap(item=>{const gift=(item.pricingSnapshot as {promotion?:{gift?:{offerId:string}}})?.promotion?.gift;return [item.offerId,...(gift?[gift.offerId]:[])];});
    const items=await offerDeliveryAvailability(this.prisma,[...new Set(ids)]);
    if(!this.cdek.enabled())for(const item of items){item.methods=item.methods.filter(x=>x!=='CDEK');item.cdekReason='СДЭК временно недоступен';}
    else {
      const groups=new Map<string,typeof cart.items>();
      for(const item of cart.items){const info=items.find(x=>x.offerId===item.offerId);if(info?.methods.includes('CDEK')){const key=`${info.supplierOrganizationId}:${info.warehouseId}`;groups.set(key,[...(groups.get(key)??[]),item]);}}
      for(const group of groups.values())try{await this.packingSource({...cart,items:group},this.prisma);}catch(error){
        if(!(error instanceof ConflictException))throw error;
        for(const row of items.filter(x=>group.some(item=>item.offerId===x.offerId))){row.methods=row.methods.filter(x=>x!=='CDEK');row.cdekReason=error.message;}
      }
    }
    const common:DeliveryChoice[]=items.length&&items.length===new Set(ids).size?(['PICKUP','SUPPLIER','CDEK'] as DeliveryChoice[]).filter(method=>items.every(item=>item.methods.includes(method))):[];
    return {cartVersion:cart.version,common,items};
  }
  async assertPurchasable(db:Db,cartId:string,actor:Actor){
    const cart=await this.cart(cartId,actor,db);
    const ids=cart.items.flatMap(item=>{const gift=(item.pricingSnapshot as {promotion?:{gift?:{offerId:string}}})?.promotion?.gift;return [item.offerId,...(gift?[gift.offerId]:[])];});
    const rows=await offerDeliveryAvailability(db,[...new Set(ids)]);
    if(ids.some(id=>!rows.find(row=>row.offerId===id)?.methods.some(method=>method!=='CDEK'||this.cdek.enabled())))throw new ConflictException('Для части товаров нет доступного способа получения. Проверьте состав заказа.');
  }
  async preparePlan(db:Db,cartId:string,plan:NonNullable<CheckoutCartRequest['deliveryPlan']>,actor:Actor,claimedVersion:number){
    const cart=await this.cart(cartId,actor,db);
    if(cart.version!==claimedVersion||!['DRAFT','ACTIVE'].includes(cart.status))throw stale();
    const requested=plan.flatMap(x=>x.offerIds);
    if(requested.length!==cart.items.length||new Set(requested).size!==requested.length||cart.items.some(x=>!requested.includes(x.offerId)))throw new ConflictException('Выберите доставку для всех товаров без повторения позиций.');
    const suppliers=[...new Set(cart.items.map(x=>x.offer.supplierOrganizationId))].sort();
    await db.$queryRaw(Prisma.sql`SELECT "organizationId" FROM "SupplierProfile" WHERE "organizationId" IN (${Prisma.join(suppliers.map(id=>Prisma.sql`${id}::uuid`))}) ORDER BY "organizationId" FOR SHARE`);
    const giftIds=cart.items.flatMap(item=>{const gift=(item.pricingSnapshot as {promotion?:{gift?:{offerId:string}}})?.promotion?.gift;return gift?[gift.offerId]:[];});
    const availability=await offerDeliveryAvailability(db,[...new Set([...requested,...giftIds])]);
    const bySupplier=new Map<string,PurchaseDeliveryRequest[]>(),warehouses=new Map<string,string>();
    for(const group of plan){
      const rows=cart.items.filter(x=>group.offerIds.includes(x.offerId));
      const supplier=rows[0]?.offer.supplierOrganizationId;
      if(!supplier||rows.some(x=>x.offer.supplierOrganizationId!==supplier))throw new ConflictException('Отправление должно принадлежать одному поставщику.');
      const method=group.request.method==='CDEK_SANDBOX'?'CDEK':group.request.method;
      const requiredIds=rows.flatMap(item=>{const gift=(item.pricingSnapshot as {promotion?:{gift?:{offerId:string}}})?.promotion?.gift;return [item.offerId,...(gift?[gift.offerId]:[])];});
      if(requiredIds.some(id=>!availability.find(x=>x.offerId===id)?.methods.includes(method)))throw new ConflictException('Способы получения изменились. Проверьте доставку товаров и подарков.');
      let request:PurchaseDeliveryRequest=group.request.method==='SUPPLIER'?{method:'SUPPLIER',address:group.request.address}:{method:'PICKUP'};
      if(group.request.method==='CDEK_SANDBOX'){
        const checked=await this.assertSelection(db,cartId,group.request,actor,claimedVersion);
        const quoteOffers=checked.offerIds??cart.items.map(x=>x.offerId);
        if(quoteOffers.length!==group.offerIds.length||quoteOffers.some(id=>!group.offerIds.includes(id)))throw stale();
        request={method:'CDEK_SANDBOX',quoteId:group.request.quoteId,tariffCode:group.request.tariffCode,snapshot:checked.snapshot};
        for(const row of rows)warehouses.set(row.offerId,checked.warehouseId);
      }
      bySupplier.set(supplier,[...(bySupplier.get(supplier)??[]),request]);
    }
    const requests=new Map<string,PurchaseDeliveryRequest>();
    for(const [supplier,parts] of bySupplier){
      const first=parts[0];
      if(parts.length===1){requests.set(supplier,first);continue;}
      if(first.method!=='CDEK_SANDBOX'||parts.some(x=>x.method!=='CDEK_SANDBOX'))throw new ConflictException('Выберите один способ получения для товаров одного поставщика.');
      requests.set(supplier,{...first,shipments:parts.flatMap(x=>x.method==='CDEK_SANDBOX'&&x.snapshot?[{quoteId:x.quoteId,tariffCode:x.tariffCode,snapshot:x.snapshot}]:[])});
    }
    return {requests,warehouses};
  }
  async points(cartId:string, cityCode:number, actor:Actor) {await this.cart(cartId,actor);return this.cdek.points(cityCode,'receive');}

  private async source(cartId: string, input: CartDeliveryInput, actor: Actor, db: Db, lock = false, claimedVersion?: number) {
    input = cartDeliveryInputSchema.parse(input);
    const cart = await this.cart(cartId,actor,db);
    if (cart.version !== (claimedVersion ?? input.expectedVersion) || (claimedVersion !== undefined && claimedVersion !== input.expectedVersion + 1) || !['DRAFT','ACTIVE'].includes(cart.status)) throw stale();
    if(input.offerIds){
      if(new Set(input.offerIds).size!==input.offerIds.length||input.offerIds.some(id=>!cart.items.some(item=>item.offerId===id)))throw stale();
      cart.items=cart.items.filter(item=>input.offerIds!.includes(item.offerId));
    }
    const {lines,warehouse,parcels,origin} = await this.packingSource(cart,db,lock);
    const fingerprint = createHash('sha256').update(JSON.stringify({cartVersion:input.expectedVersion,items:cart.items.map(x=>[x.offerId,x.quantity.toString(),x.totalPriceMinor.toString(),x.offer.version,x.pricingSnapshot]),lines,warehouse,input})).digest('hex');
    return {fingerprint,parcels,origin,warehouse};
  }

  private async packingSource(cart: Awaited<ReturnType<CartDeliveryService['cart']>>, db: Db, lock = false) {
    if (cart.currency !== 'KZT' || new Set(cart.items.map(x=>x.offer.supplierOrganizationId)).size !== 1) throw new ConflictException('Расчёт доступен для заказа одного поставщика в тенге.');
    const quantities = new Map<string, Prisma.Decimal>();
    for (const item of cart.items) {
      quantities.set(item.offerId,(quantities.get(item.offerId) ?? new Prisma.Decimal(0)).plus(item.quantity));
      const snapshot = item.pricingSnapshot as {promotion?:{gift?:{offerId:string;quantity:string}}};
      if (snapshot.promotion?.gift) {
        const gift = snapshot.promotion.gift;
        quantities.set(gift.offerId,(quantities.get(gift.offerId) ?? new Prisma.Decimal(0)).plus(gift.quantity));
      }
    }
    if (!quantities.size) throw new ConflictException('В заказе нет товаров.');
    const ids = [...quantities.keys()].sort();
    const supplier = cart.items[0].offer.supplierOrganizationId;
    const policy=(await deliveryPolicies(db,[supplier],lock)).find(x=>x.supplierOrganizationId===supplier);
    if(policy&&!supplierDeliveryPolicySchema.parse(policy.policy).methods.includes('CDEK'))throw new ConflictException('Поставщик отключил доставку СДЭК. Выберите другой способ.');
    const packages = await db.$queryRaw<PackageRow[]>(Prisma.sql`SELECT * FROM "SupplierShippingPackage" WHERE "offerId" IN (${Prisma.join(ids.map(id=>Prisma.sql`${id}::uuid`))}) AND "organizationId"=${supplier}::uuid ORDER BY "offerId" ${lock?Prisma.sql`FOR SHARE`:Prisma.empty}`);
    const lines = ids.map(offerId=>{
      const row = packages.find(x=>x.offerId===offerId);
      if (!row) throw new ConflictException(`Поставщик не заполнил транспортную упаковку: ${cart.items.find(x=>x.offerId===offerId)?.offer.productVariant.product.canonicalName ?? 'подарок по акции'}.`);
      return {offerId,version:row.version,quantity:quantities.get(offerId)!.toString(),package:shippingPackageSchema.parse(row.package)};
    });
    const origin = lines[0].package;
    if (lines.some(x=>x.package.warehouseId!==origin.warehouseId || x.package.fromCityCode!==origin.fromCityCode)) throw new ConflictException('Товары отправляются с разных складов. Уточните доставку у поставщика.');
    if (lock) await db.$queryRaw`SELECT "id" FROM "Warehouse" WHERE "id"=${origin.warehouseId}::uuid FOR SHARE`;
    const warehouse = await db.warehouse.findFirst({where:{id:origin.warehouseId,supplierOrganizationId:supplier,status:'ACTIVE'},select:{id:true,version:true,addressLine:true,cityId:true}});
    if (!warehouse?.addressLine?.trim()) throw new ConflictException('Поставщик должен указать адрес склада отправления.');
    const parcels = shippingParcels(lines);
    return {lines,parcels,origin,warehouse};
  }
  async quote(cartId: string, input: CartDeliveryInput, actor: Actor) {
    if (!this.cdek.enabled()) throw new ServiceUnavailableException('Учебное подключение СДЭК отключено. Выберите другой способ доставки.');
    const source = await this.source(cartId,input,actor,this.prisma);
    if (input.deliveryPoint) {
      const points=await this.cdek.points(input.toCityCode,'receive');
      if (!points.some(point=>point.code===input.deliveryPoint&&point.address===input.destination)) throw new ConflictException('Пункт выдачи изменился. Выберите его заново.');
    }
    const calculated = await this.cdek.quote({fromCityCode:source.origin.fromCityCode,toCityCode:input.toCityCode,fromAddress:source.warehouse.addressLine!,toAddress:input.destination,packages:source.parcels});
    calculated.tariffs=calculated.tariffs.filter(tariff=>tariff.deliveryMode===(input.deliveryPoint?2:1));
    // Cart and packing may have changed while the carrier was responding.
    return this.prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT "id" FROM "Cart" WHERE "id"=${cartId}::uuid FOR SHARE`;
      const current = await this.source(cartId,input,actor,tx,true);
      if (current.fingerprint!==source.fingerprint) throw stale();
      const id=randomUUID(), expiresAt=new Date(Date.now()+15*60_000);
      const quote=cartDeliveryQuoteSchema.parse({...calculated,id,cartVersion:input.expectedVersion,expiresAt:expiresAt.toISOString(),destination:input.destination,fromCityName:source.origin.fromCityName,packages:source.parcels,...(input.offerIds?{offerIds:input.offerIds}:{})});
      await tx.$executeRaw`INSERT INTO "CartDeliveryQuote" ("id","cartId","organizationId","fingerprint","input","quote","expiresAt") VALUES (${id}::uuid,${cartId}::uuid,${actor.organizationId}::uuid,${source.fingerprint},${JSON.stringify(input)}::jsonb,${JSON.stringify(quote)}::jsonb,${expiresAt})`;
      return quote;
    });
  }
  async assertSelection(db: Db, cartId: string, selection: CartDeliverySelection, actor: Actor, claimedVersion?: number) {
    const rows=await db.$queryRaw<Array<{fingerprint:string;input:CartDeliveryInput;quote:unknown;expiresAt:Date}>>`SELECT * FROM "CartDeliveryQuote" WHERE "id"=${selection.quoteId}::uuid AND "cartId"=${cartId}::uuid AND "organizationId"=${actor.organizationId}::uuid`;
    const row=rows[0];
    if (!row || row.expiresAt.getTime()<=Date.now()) throw stale();
    const source=await this.source(cartId,row.input,actor,db,true,claimedVersion);
    const quote=cartDeliveryQuoteSchema.parse(row.quote);
    if (row.fingerprint!==source.fingerprint || !quote.tariffs.some(x=>x.code===selection.tariffCode)) throw stale();
    return {snapshot:quote,warehouseId:source.origin.warehouseId,offerIds:row.input.offerIds};
  }
}
