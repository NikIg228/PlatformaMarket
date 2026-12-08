import {ConflictException,Injectable,NotFoundException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {supplierDeliveryPolicySchema,type SaveSupplierDeliveryPolicy} from '@marketplace/schemas';
import {PrismaService} from '../../platform/prisma/prisma.service';
import {deliveryPolicies,offerDeliveryAvailability} from './delivery-availability';

@Injectable()
export class SupplierDeliveryService{
  constructor(private readonly prisma:PrismaService){}
  private async requireSupplier(id:string){
    if(!await this.prisma.supplierProfile.findUnique({where:{organizationId:id},select:{organizationId:true}}))throw new NotFoundException('Поставщик не найден.');
  }
  async settings(organizationId:string){
    await this.requireSupplier(organizationId);
    const [row]=await deliveryPolicies(this.prisma,[organizationId]);
    return {version:row?.version??0,policy:row?supplierDeliveryPolicySchema.parse(row.policy):null};
  }
  async save(input:SaveSupplierDeliveryPolicy,actor:{organizationId:string;actorId:string}){
    await this.requireSupplier(actor.organizationId);
    return this.prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT "organizationId" FROM "SupplierProfile" WHERE "organizationId"=${actor.organizationId}::uuid FOR UPDATE`;
      const [current]=await deliveryPolicies(tx,[actor.organizationId]);
      if((current?.version??0)!==input.expectedVersion)throw new ConflictException('Настройки доставки изменились. Обновите страницу.');
      const version=input.expectedVersion+1;
      await tx.$executeRaw`INSERT INTO "SupplierDeliverySettings" ("supplierOrganizationId","version","policy") VALUES (${actor.organizationId}::uuid,${version},${JSON.stringify(input.policy)}::jsonb)
        ON CONFLICT ("supplierOrganizationId") DO UPDATE SET "version"=EXCLUDED."version","policy"=EXCLUDED."policy","updatedAt"=CURRENT_TIMESTAMP`;
      await tx.auditLog.create({data:{...actor,action:'supplier.delivery.settings.saved',entityType:'SupplierProfile',entityId:actor.organizationId,after:input.policy as Prisma.InputJsonValue}});
      await tx.outboxEvent.create({data:{aggregateType:'SupplierProfile',aggregateId:actor.organizationId,eventType:'SupplierDeliverySettingsChanged',payload:{supplierOrganizationId:actor.organizationId,version}}});
      return {version,policy:input.policy};
    });
  }
  async readiness(organizationId:string){
    await this.requireSupplier(organizationId);
    const offers=await this.prisma.supplierOffer.findMany({where:{supplierOrganizationId:organizationId,status:{not:'ARCHIVED'}},select:{id:true},orderBy:{id:'asc'}});
    const items=await offerDeliveryAvailability(this.prisma,offers.map(x=>x.id));
    return {total:items.length,ready:items.filter(x=>x.methods.includes('CDEK')).length,items};
  }
}
