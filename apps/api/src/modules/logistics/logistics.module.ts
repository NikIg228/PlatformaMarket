import { Module } from "@nestjs/common";
import { SuppliersModule } from "../suppliers/suppliers.module";
import { LogisticsController } from "./logistics.controller";
import { LogisticsService } from "./logistics.service";
import { CdekSandboxAdapter } from "./cdek-sandbox.adapter";
import { CdekSandboxController } from "./cdek-sandbox.controller";
import { CdekSandboxShipmentService } from "./cdek-sandbox-shipment.service";
import { CartDeliveryController } from './cart-delivery.controller';
import { CartDeliveryService } from './cart-delivery.service';
import {SupplierDeliveryService} from './supplier-delivery.service';
import {SupplierDeliveryController} from './supplier-delivery.controller';
import { YandexDeliveryAdapter } from './yandex-delivery.adapter';
import { YandexCartDeliveryService } from './yandex-cart-delivery.service';
import { YandexCartDeliveryController } from './yandex-cart-delivery.controller';
import { JanaPostLocalController } from "./janapost-local.controller";

@Module({ imports: [SuppliersModule], controllers: [LogisticsController, CdekSandboxController, CartDeliveryController,SupplierDeliveryController,YandexCartDeliveryController, JanaPostLocalController], providers: [LogisticsService, CdekSandboxAdapter, CdekSandboxShipmentService, CartDeliveryService,SupplierDeliveryService, YandexDeliveryAdapter,YandexCartDeliveryService], exports: [LogisticsService, CartDeliveryService, YandexDeliveryAdapter] })
export class LogisticsModule {}
