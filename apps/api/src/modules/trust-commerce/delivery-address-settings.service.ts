import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { deliveryAddressFieldsSchema, deliveryStreetAddress, deliveryAccessAddress, type SaveDeliveryAddress, type DeliveryAddressSettingsItem } from '@marketplace/schemas';
import { PrismaService } from '../../platform/prisma/prisma.service';
import type { SupplierActorContext } from '../suppliers/supplier-access.service';

@Injectable()
export class DeliveryAddressSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(context: SupplierActorContext): Promise<DeliveryAddressSettingsItem[]> {
    const [addresses, warehouses, profile] = await Promise.all([
      this.prisma.address.findMany({ where: { organizationId: context.organizationId, legalProfiles: { none: {} } }, include: { city: true, country: true }, orderBy: { line1: 'asc' } }),
      this.prisma.warehouse.findMany({ where: { supplierOrganizationId: context.organizationId, status: 'ACTIVE' }, include: { city: { include: { region: { include: { country: true } } } } }, orderBy: { name: 'asc' } }),
      this.prisma.organizationProfile.findUnique({ where: { organizationId: context.organizationId } }),
    ]);
    return [
      ...addresses.map(row => {
        const parsed = deliveryAddressFieldsSchema.safeParse(row.deliveryDetails);
        const fields = parsed.success && parsed.data.cityId === row.cityId && deliveryStreetAddress(parsed.data) === row.line1 ? parsed.data : null;
        return { id: row.id, kind: 'ADDRESS' as const, version: row.version, label: fields?.name ?? row.line1,
          cityId: row.cityId, city: row.city.nameRu, country: row.country.nameRu, address: row.line1, code: null,
          fields, isDefault: profile?.deliveryAddressId === row.id, routingReady: row.latitude !== null && row.longitude !== null && row.geoStatus !== 'REJECTED' };
      }),
      ...warehouses.map(row => {
        const parsed = deliveryAddressFieldsSchema.safeParse(row.deliveryDetails);
        const fields = parsed.success && parsed.data.cityId === row.cityId && this.warehouseLine(row.city?.nameRu ?? '', parsed.data) === row.addressLine ? parsed.data : null;
        return { id: row.id, kind: 'WAREHOUSE' as const, version: row.version, label: row.name,
          cityId: row.cityId, city: row.city?.nameRu ?? '', country: row.city?.region.country.nameRu ?? '', address: row.addressLine ?? '', code: row.code,
          fields, isDefault: false, routingReady: row.latitude !== null && row.longitude !== null && row.geoStatus !== 'REJECTED' };
      }),
    ];
  }

  private warehouseLine(city: string, fields: SaveDeliveryAddress['fields']) {
    return [city, deliveryStreetAddress(fields), deliveryAccessAddress(fields)].filter(Boolean).join(', ');
  }

  async save(input: SaveDeliveryAddress, context: SupplierActorContext) {
    await this.prisma.$transaction(async tx => {
      // Serialize default-address changes and replay within this tenant only.
      await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id"=${context.organizationId}::uuid FOR UPDATE`;
      const city = await tx.city.findUnique({ where: { id: input.fields.cityId }, include: { region: true } });
      if (!city) throw new BadRequestException('Выберите город из списка.');
      const fields = input.fields;
      const resetGeo = { latitude: null, longitude: null, geoStatus: 'UNVERIFIED' as const, geoMethod: null, geoEvidence: Prisma.JsonNull, geoVerifiedAt: null, geoVerifiedById: null };
      if (input.kind === 'ADDRESS') {
        const profile = await tx.organizationProfile.findUnique({ where: { organizationId: context.organizationId } });
        if (!profile) throw new ConflictException('Сначала заполните данные организации.');
        const row = await tx.address.findFirst({ where: { id: input.id, organizationId: context.organizationId }, include: { legalProfiles: { select: { organizationId: true } } } });
        if (input.expectedVersion > 0 && !row) throw new NotFoundException('Адрес не найден.');
        if (row?.legalProfiles.length) throw new ConflictException('Юридический адрес изменяется в реквизитах. Добавьте отдельный адрес доставки.');
        const data = { cityId: city.id, regionId: city.regionId, countryId: city.region.countryId,
          line1: deliveryStreetAddress(fields), line2: deliveryAccessAddress(fields) || null,
          postalCode: fields.postalCode || null, deliveryDetails: fields as Prisma.InputJsonValue };
        if (!row) {
          await tx.address.create({ data: { id: input.id, organizationId: context.organizationId, ...data } });
        } else {
          const parsed = deliveryAddressFieldsSchema.safeParse(row.deliveryDetails);
          const same = parsed.success && JSON.stringify(parsed.data) === JSON.stringify(fields);
          if (input.expectedVersion === 0 && same) return;
          if (row.version !== input.expectedVersion) throw new ConflictException('Адрес изменился. Загрузите сохранённую версию.');
          const moved = row.cityId !== data.cityId || row.line1 !== data.line1 || row.line2 !== data.line2;
          const result = await tx.address.updateMany({ where: { id: row.id, organizationId: context.organizationId, version: input.expectedVersion }, data: { ...data, ...(moved ? resetGeo : {}), version: { increment: 1 } } });
          if (result.count !== 1) throw new ConflictException('Адрес изменился. Загрузите сохранённую версию.');
        }
        if (input.makeDefault) await tx.organizationProfile.update({ where: { organizationId: context.organizationId }, data: { deliveryAddressId: input.id } });
        if (input.makeDefault || profile.deliveryAddressId === input.id) await tx.organization.update({ where: { id: context.organizationId }, data: { version: { increment: 1 } } });
      } else {
        if (input.makeDefault) throw new BadRequestException('Основной адрес выбирается только для получения.');
        const supplier = await tx.supplierProfile.findUnique({ where: { organizationId: context.organizationId } });
        if (!supplier) throw new NotFoundException('Поставщик не найден.');
        const row = await tx.warehouse.findFirst({ where: { id: input.id, supplierOrganizationId: context.organizationId, status: 'ACTIVE' } });
        if (input.expectedVersion > 0 && !row) throw new NotFoundException('Склад не найден.');
        const data = { name: fields.name, cityId: city.id, addressLine: this.warehouseLine(city.nameRu, fields), deliveryDetails: fields as Prisma.InputJsonValue };
        if (!row) await tx.warehouse.create({ data: { id: input.id, supplierOrganizationId: context.organizationId, code: `W-${BigInt(`0x${input.id.replaceAll('-', '')}`).toString(36).toUpperCase()}`, ...data } });
        else {
          const parsed = deliveryAddressFieldsSchema.safeParse(row.deliveryDetails);
          if (input.expectedVersion === 0 && parsed.success && JSON.stringify(parsed.data) === JSON.stringify(fields)) return;
          if (row.version !== input.expectedVersion) throw new ConflictException('Склад изменился. Загрузите сохранённую версию.');
          const moved = row.cityId !== data.cityId || row.addressLine !== data.addressLine;
          const result = await tx.warehouse.updateMany({ where: { id: row.id, supplierOrganizationId: context.organizationId, version: input.expectedVersion }, data: { ...data, ...(moved ? resetGeo : {}), version: { increment: 1 } } });
          if (result.count !== 1) throw new ConflictException('Склад изменился. Загрузите сохранённую версию.');
        }
      }
      await tx.auditLog.create({ data: { ...context, action: 'delivery.location.saved', entityType: input.kind === 'ADDRESS' ? 'Address' : 'Warehouse', entityId: input.id,
        after: { version: input.expectedVersion + 1, makeDefault: input.makeDefault } } });
    });
    return this.list(context);
  }
}
