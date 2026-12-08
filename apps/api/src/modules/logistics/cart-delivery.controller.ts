import { BadRequestException, Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { cartDeliveryInputSchema, cdekCityQuerySchema, cdekPointsQuerySchema, saveShippingPackageSchema } from '@marketplace/schemas';
import { PermissionsGuard } from '../access-control/permissions.guard';
import { RequirePermissions } from '../access-control/require-permissions.decorator';
import { ApiCoreBody, ApiCoreErrors, ApiCoreProtected, ApiCoreQuery, ApiCoreResponse, ApiUuidParam } from '../../platform/openapi/core-openapi';
import { CartDeliveryService } from './cart-delivery.service';

@ApiTags('logistics')
@ApiCoreProtected()
@ApiCoreErrors()
@UseGuards(PermissionsGuard)
@Controller()
export class CartDeliveryController {
  constructor(private readonly delivery: CartDeliveryService) {}
  @Get('offers/:id/shipping-package')
  @RequirePermissions('catalog.offer.edit')
  @ApiUuidParam('id','Offer identifier')
  @ApiCoreResponse('ShippingPackageResult')
  packing(@Param('id',ParseUUIDPipe) id:string,@Headers('x-organization-id') organizationId:string,@Headers('x-user-id') actorId:string) { return this.delivery.packing(id,{organizationId,actorId}); }
  @Post('offers/:id/shipping-package')
  @RequirePermissions('catalog.offer.edit')
  @ApiUuidParam('id','Offer identifier')
  @ApiCoreBody('SaveShippingPackage')
  @ApiCoreResponse('ShippingPackageResult',201)
  save(@Param('id',ParseUUIDPipe) id:string,@Headers('x-organization-id') organizationId:string,@Headers('x-user-id') actorId:string,@Body() body:unknown) {
    const parsed=saveShippingPackageSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Проверьте склад, город, количество в коробке, вес и габариты.');
    return this.delivery.savePacking(id,parsed.data,{organizationId,actorId});
  }
  @Get('offers/:id/shipping-package/cities')
  @RequirePermissions('catalog.offer.edit')
  @ApiUuidParam('id','Offer identifier')
  @ApiCoreQuery('CdekCityQuery')
  @ApiCoreResponse('CdekCities')
  originCities(@Param('id',ParseUUIDPipe) id:string,@Headers('x-organization-id') organizationId:string,@Headers('x-user-id') actorId:string,@Query() query:unknown) {
    const parsed=cdekCityQuerySchema.safeParse(query); if(!parsed.success) throw new BadRequestException('Введите название города.');
    return this.delivery.cities('offer',id,parsed.data.city,{organizationId,actorId});
  }
  @Get('carts/:id/cdek-sandbox')
  @RequirePermissions('order.create')
  @ApiUuidParam('id','Cart identifier')
  @ApiCoreResponse('CartDeliveryStatus')
  status(@Param('id',ParseUUIDPipe) id:string,@Headers('x-organization-id') organizationId:string,@Headers('x-user-id') actorId:string) {return this.delivery.status(id,{organizationId,actorId});}
  @Get('carts/:id/delivery-availability')
  @RequirePermissions('order.create')
  @ApiUuidParam('id','Cart identifier')
  @ApiCoreResponse('CartDeliveryAvailability')
  availability(@Param('id',ParseUUIDPipe) id:string,@Headers('x-organization-id') organizationId:string,@Headers('x-user-id') actorId:string){return this.delivery.availability(id,{organizationId,actorId});}
  @Get('carts/:id/cdek-sandbox/cities')
  @RequirePermissions('order.create')
  @ApiUuidParam('id','Cart identifier')
  @ApiCoreQuery('CdekCityQuery')
  @ApiCoreResponse('CdekCities')
  cities(@Param('id',ParseUUIDPipe) id:string,@Headers('x-organization-id') organizationId:string,@Headers('x-user-id') actorId:string,@Query() query:unknown) {
    const parsed=cdekCityQuerySchema.safeParse(query); if(!parsed.success) throw new BadRequestException('Введите название города.');
    return this.delivery.cities('cart',id,parsed.data.city,{organizationId,actorId});
  }
  @Post('carts/:id/cdek-sandbox/quotes')
  @RequirePermissions('order.create')
  @ApiUuidParam('id','Cart identifier')
  @ApiCoreBody('CartDeliveryInput')
  @ApiCoreResponse('CartDeliveryQuote',201)
  quote(@Param('id',ParseUUIDPipe) id:string,@Headers('x-organization-id') organizationId:string,@Headers('x-user-id') actorId:string,@Body() body:unknown) {
    const parsed=cartDeliveryInputSchema.safeParse(body); if(!parsed.success) throw new BadRequestException('Выберите город и укажите адрес получения.');
    return this.delivery.quote(id,parsed.data,{organizationId,actorId});
  }
  @Get('carts/:id/cdek-sandbox/points')
  @RequirePermissions('order.create')
  @ApiUuidParam('id','Cart identifier')
  @ApiCoreQuery('CdekPointsQuery')
  @ApiCoreResponse('CdekPoints')
  points(@Param('id',ParseUUIDPipe) id:string,@Headers('x-organization-id') organizationId:string,@Headers('x-user-id') actorId:string,@Query() query:unknown) {
    const parsed=cdekPointsQuerySchema.safeParse(query);if(!parsed.success||parsed.data.purpose!=='receive')throw new BadRequestException('Выберите город получения.');
    return this.delivery.points(id,parsed.data.cityCode,{organizationId,actorId});
  }
}
