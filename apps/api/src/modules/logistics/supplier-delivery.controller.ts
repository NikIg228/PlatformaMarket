import {BadRequestException,Body,Controller,Get,Headers,Post,UseGuards} from '@nestjs/common';
import {ApiTags} from '@nestjs/swagger';
import {saveSupplierDeliveryPolicySchema} from '@marketplace/schemas';
import {PermissionsGuard} from '../access-control/permissions.guard';
import {RequirePermissions} from '../access-control/require-permissions.decorator';
import {ApiCoreBody,ApiCoreErrors,ApiCoreProtected,ApiCoreResponse} from '../../platform/openapi/core-openapi';
import {SupplierDeliveryService} from './supplier-delivery.service';

@ApiTags('logistics')
@ApiCoreProtected()
@ApiCoreErrors()
@UseGuards(PermissionsGuard)
@Controller('supplier-delivery')
export class SupplierDeliveryController{
  constructor(private readonly delivery:SupplierDeliveryService){}
  @Get('settings') @RequirePermissions('delivery.view') @ApiCoreResponse('SupplierDeliveryPolicyResult')
  settings(@Headers('x-organization-id') id:string){return this.delivery.settings(id);}
  @Get('readiness') @RequirePermissions('delivery.view') @ApiCoreResponse('SupplierDeliveryReadiness')
  readiness(@Headers('x-organization-id') id:string){return this.delivery.readiness(id);}
  @Post('settings') @RequirePermissions('delivery.manage') @ApiCoreBody('SaveSupplierDeliveryPolicy') @ApiCoreResponse('SupplierDeliveryPolicyResult',201)
  save(@Headers('x-organization-id') organizationId:string,@Headers('x-user-id') actorId:string,@Body() body:unknown){
    const parsed=saveSupplierDeliveryPolicySchema.safeParse(body);
    if(!parsed.success)throw new BadRequestException('Проверьте способы и условия доставки.');
    return this.delivery.save(parsed.data,{organizationId,actorId});
  }
}
