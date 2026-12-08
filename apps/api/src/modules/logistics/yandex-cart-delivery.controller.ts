import { BadRequestException, Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { yandexCartInputSchema } from '@marketplace/schemas';
import { PermissionsGuard } from '../access-control/permissions.guard';
import { RequirePermissions } from '../access-control/require-permissions.decorator';
import { ApiCoreBody, ApiCoreErrors, ApiCoreProtected, ApiCoreResponse, ApiUuidParam } from '../../platform/openapi/core-openapi';
import { YandexCartDeliveryService } from './yandex-cart-delivery.service';

@ApiTags('logistics')
@ApiCoreProtected()
@ApiCoreErrors()
@UseGuards(PermissionsGuard)
@Controller('carts')
export class YandexCartDeliveryController {
  constructor(private readonly delivery: YandexCartDeliveryService) {}

  @Get(':id/yandex')
  @RequirePermissions('order.create')
  @ApiUuidParam('id', 'Cart identifier')
  @ApiCoreResponse('YandexCartContext')
  context(@Param('id', ParseUUIDPipe) id: string, @Headers('x-organization-id') organizationId: string, @Headers('x-user-id') actorId: string) {
    return this.delivery.context(id, { organizationId, actorId });
  }

  @Post(':id/yandex/estimate')
  @RequirePermissions('order.create')
  @ApiUuidParam('id', 'Cart identifier')
  @ApiCoreBody('YandexCartInput')
  @ApiCoreResponse('YandexCartEstimate', 201)
  estimate(@Param('id', ParseUUIDPipe) id: string,
    @Headers('x-organization-id') organizationId: string,
    @Headers('x-user-id') actorId: string, @Body() body: unknown) {
    const parsed = yandexCartInputSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Выберите сохранённый адрес, товары отправления и тариф.');
    return this.delivery.estimate(id, parsed.data, { organizationId, actorId });
  }
}
