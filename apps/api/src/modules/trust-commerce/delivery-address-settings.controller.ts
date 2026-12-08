import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, Put, UseGuards } from '@nestjs/common';
import { AccessControlService } from '../access-control/access-control.service';
import { saveDeliveryAddressSchema } from '@marketplace/schemas';
import { PermissionsGuard } from '../access-control/permissions.guard';
import { RequirePermissions } from '../access-control/require-permissions.decorator';
import { ApiCoreBody, ApiCoreResponse } from '../../platform/openapi/core-openapi';
import { DeliveryAddressSettingsService } from './delivery-address-settings.service';

@Controller('delivery/settings-locations')
@UseGuards(PermissionsGuard)
export class DeliveryAddressSettingsController {
  constructor(private readonly settings: DeliveryAddressSettingsService, private readonly access: AccessControlService) {}
  @Get()
  @RequirePermissions('geo.view')
  @ApiCoreResponse('DeliveryAddressSettings')
  list(@Headers('x-user-id') actorId: string, @Headers('x-organization-id') organizationId: string) {
    return this.settings.list({ actorId, organizationId });
  }
  @Put()
  @RequirePermissions('geo.manage')
  @ApiCoreBody('SaveDeliveryAddress')
  @ApiCoreResponse('DeliveryAddressSettings')
  async save(@Body() body: unknown, @Headers('x-user-id') actorId: string, @Headers('x-organization-id') organizationId: string) {
    const parsed = saveDeliveryAddressSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    if (parsed.data.kind === 'WAREHOUSE' && !(await this.access.hasAll(actorId, organizationId, ['supplier.warehouse.manage']))) throw new ForbiddenException('Недостаточно прав для изменения склада.');
    return this.settings.save(parsed.data, { actorId, organizationId });
  }
}
