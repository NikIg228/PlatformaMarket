import {Prisma} from '@prisma/client';
import {shippingPackageSchema,transportPackageSchema,supplierDeliveryPolicySchema,type DeliveryChoice,type OfferDeliveryAvailability,type SupplierDeliveryPolicy} from '@marketplace/schemas';

export type DeliveryPolicyRow={supplierOrganizationId:string;version:number;policy:SupplierDeliveryPolicy};
export async function deliveryPolicies(db:Prisma.TransactionClient,ids:string[],lock=false){
  if(!ids.length)return [];
  return db.$queryRaw<DeliveryPolicyRow[]>(Prisma.sql`SELECT * FROM "SupplierDeliverySettings" WHERE "supplierOrganizationId" IN (${Prisma.join(ids.map(id=>Prisma.sql`${id}::uuid`))}) ORDER BY "supplierOrganizationId" ${lock?Prisma.sql`FOR SHARE`:Prisma.empty}`);
}
export async function offerDeliveryAvailability(db:Prisma.TransactionClient,ids:string[]):Promise<OfferDeliveryAvailability[]>{
  if(!ids.length)return [];
  const offers=await db.supplierOffer.findMany({where:{id:{in:ids}},include:{productVariant:{select:{product:{select:{canonicalName:true}}}},deliveryOptions:{where:{status:'ACTIVE'},include:{warehouse:true}}}});
  const policies=await deliveryPolicies(db,[...new Set(offers.map(x=>x.supplierOrganizationId))]);
  const packages=await db.$queryRaw<Array<{offerId:string;package:unknown}>>(Prisma.sql`SELECT "offerId","package" FROM "SupplierShippingPackage" WHERE "offerId" IN (${Prisma.join(ids.map(id=>Prisma.sql`${id}::uuid`))})`);
  const parsed=packages.map(x=>({offerId:x.offerId,result:shippingPackageSchema.safeParse(x.package)}));
  const transport=packages.map(x=>({offerId:x.offerId,result:transportPackageSchema.safeParse(x.package)}));
  const warehouses=await db.warehouse.findMany({where:{id:{in:transport.flatMap(x=>x.result.success?[x.result.data.warehouseId]:[])},status:'ACTIVE'}});
  return offers.map(offer=>{
    const stored=policies.find(x=>x.supplierOrganizationId===offer.supplierOrganizationId);
    const policy=stored?supplierDeliveryPolicySchema.parse(stored.policy):null;
    // Existing offers retain explicitly configured options until their supplier saves a policy.
    const allowed=(method:DeliveryChoice)=>!policy||policy.methods.includes(method);
    const options=offer.deliveryOptions.filter(x=>x.warehouse.status==='ACTIVE'&&x.warehouse.supplierOrganizationId===offer.supplierOrganizationId&&Boolean(x.warehouse.addressLine?.trim()));
    const pickup=options.find(x=>x.method==='PICKUP');
    const own=options.some(x=>['SUPPLIER_CITY','SELECTED_CITIES','NATIONWIDE'].includes(x.method));
    const pack=parsed.find(x=>x.offerId===offer.id)?.result;
    const warehouse=pack?.success?warehouses.find(x=>x.id===pack.data.warehouseId&&x.supplierOrganizationId===offer.supplierOrganizationId):null;
    const cdekReason=!allowed('CDEK')?'Поставщик отключил СДЭК':!pack?.success?'Не заполнены вес и габариты упаковки':pack.data.enabled===false?'СДЭК отключён для товара':!warehouse?.addressLine?.trim()?'Не указан действующий склад отправления':null;
    const box=transport.find(x=>x.offerId===offer.id)?.result;
    const origin=box?.success?warehouses.find(x=>x.id===box.data.warehouseId&&x.supplierOrganizationId===offer.supplierOrganizationId):null;
    const yandexReason=!policy?.yandexEnabled?'Поставщик не подключил Яндекс Доставку':!box?.success?'Не заполнены вес и габариты упаковки':box.data.enabled===false?'Доставка перевозчиком отключена для товара':!origin?.addressLine?.trim()?'Не указан действующий склад отправления':origin.latitude==null||origin.longitude==null||origin.geoStatus==='REJECTED'?'Не указаны корректные координаты склада':null;
    const methods:DeliveryChoice[]=[];
    if(pickup&&allowed('PICKUP'))methods.push('PICKUP');
    if(own&&allowed('SUPPLIER'))methods.push('SUPPLIER');
    if(!cdekReason)methods.push('CDEK');
    return {offerId:offer.id,supplierOrganizationId:offer.supplierOrganizationId,name:offer.productVariant.product.canonicalName,methods,cdekReason,yandexEstimate:{ready:!yandexReason,reason:yandexReason},warehouseId:warehouse?.id??origin?.id??null,pickupAddress:pickup?.warehouse.addressLine??null,pickupHours:policy?.pickupHours??pickup?.pickupInstructions??'',supplierTerms:policy?.supplierTerms??''};
  });
}
