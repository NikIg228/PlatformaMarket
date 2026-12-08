import { Module } from "@nestjs/common";
import { GeoCommerceController } from "./geo-commerce.controller";
import { GeoCommerceService } from "./geo-commerce.service";
import { DeliveryAddressSettingsController } from './delivery-address-settings.controller';
import { DeliveryAddressSettingsService } from './delivery-address-settings.service';

@Module({
  controllers: [GeoCommerceController, DeliveryAddressSettingsController],
  providers: [GeoCommerceService, DeliveryAddressSettingsService],
  exports: [GeoCommerceService],
})
export class GeoCommerceModule {}
