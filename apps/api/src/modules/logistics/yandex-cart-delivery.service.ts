import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { transportPackageSchema, supplierDeliveryPolicySchema, yandexCartEstimateSchema, yandexCartContextSchema, type YandexCartInput } from '@marketplace/schemas';
import { PrismaService } from '../../platform/prisma/prisma.service';
import { YandexDeliveryAdapter } from './yandex-delivery.adapter';
import { shippingParcels } from './cart-delivery-packing';
import { deliveryPolicies } from './delivery-availability';

type Actor = { organizationId: string; actorId: string };
const stale = () => new ConflictException('Корзина, адрес или упаковка изменились. Пересчитайте доставку.');

@Injectable()
export class YandexCartDeliveryService {
  constructor(private readonly prisma: PrismaService, private readonly yandex: YandexDeliveryAdapter) {}

  async context(cartId: string, actor: Actor) {
    const cart = await this.prisma.cart.findFirst({ where: { id: cartId, buyerOrganizationId: actor.organizationId },
      include: { items: { include: { offer: { select: { supplierOrganizationId: true } } } } } });
    if (!cart) throw new NotFoundException('Черновик не найден.');
    const addresses = (await this.prisma.address.findMany({ where: { organizationId: actor.organizationId }, orderBy: { id: 'asc' } })).map(address => {
      let ready = Boolean(address.line1.trim());
      try { this.coordinates(address); } catch { ready = false; }
      return { id: address.id, version: address.version, label: [address.line1, address.line2].filter(Boolean).join(', '), ready };
    });
    const ids = cart.items.map(item => item.offerId);
    const packages = ids.length ? await this.prisma.$queryRaw<Array<{ offerId: string; package: unknown }>>(Prisma.sql`
      SELECT "offerId","package" FROM "SupplierShippingPackage" WHERE "offerId" IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))})`) : [];
    const groups = new Map<string, { supplierId: string; warehouseId: string | null; offerIds: string[]; eligible: boolean; reason: string | null }>();
    for (const item of cart.items) {
      const pack = transportPackageSchema.safeParse(packages.find(row => row.offerId === item.offerId)?.package);
      const warehouseId = pack.success ? pack.data.warehouseId : null;
      const key = `${item.offer.supplierOrganizationId}:${warehouseId}`;
      const group = groups.get(key) ?? { supplierId: item.offer.supplierOrganizationId, warehouseId, offerIds: [], eligible: false, reason: null };
      group.offerIds.push(item.offerId); groups.set(key, group);
    }
    const address = addresses.find(value => value.ready);
    for (const group of groups.values()) {
      if (!address) { group.reason = 'Добавьте координаты адреса получения в настройках организации.'; continue; }
      try {
        await this.source(cartId, { expectedVersion: cart.version, addressId: address.id, addressVersion: address.version, offerIds: group.offerIds, tariff: 'express' }, actor);
        group.eligible = this.yandex.enabled();
        if (!group.eligible) group.reason = 'Яндекс Доставка временно недоступна.';
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        group.reason = error.message;
      }
    }
    return yandexCartContextSchema.parse({ enabled: this.yandex.enabled(), cartVersion: cart.version, addresses, shipments: [...groups.values()] });
  }

  private coordinates(point: { longitude: Prisma.Decimal | null; latitude: Prisma.Decimal | null; geoStatus: string }): [number, number] {
    if (point.longitude === null || point.latitude === null || point.geoStatus === 'REJECTED') {
      throw new ConflictException('Укажите и проверьте координаты адреса в настройках организации.');
    }
    const longitude = Number(point.longitude), latitude = Number(point.latitude);
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(longitude) > 180 || Math.abs(latitude) > 90) {
      throw new ConflictException('Координаты адреса некорректны.');
    }
    return [longitude, latitude];
  }

  private async source(cartId: string, input: YandexCartInput, actor: Actor) {
    const cart = await this.prisma.cart.findFirst({
      where: { id: cartId, buyerOrganizationId: actor.organizationId },
      include: { items: { orderBy: { id: 'asc' }, include: { offer: { select: { supplierOrganizationId: true, version: true } } } } },
    });
    if (!cart) throw new NotFoundException('Черновик не найден.');
    if (cart.version !== input.expectedVersion || !['ACTIVE', 'DRAFT'].includes(cart.status)) throw stale();
    if (cart.currency !== 'KZT') throw new ConflictException('Расчёт доступен для заказа в тенге.');
    if (new Set(input.offerIds).size !== input.offerIds.length || input.offerIds.some(id => !cart.items.some(item => item.offerId === id))) throw stale();
    const items = cart.items.filter(item => input.offerIds.includes(item.offerId));
    if (!items.length || new Set(items.map(item => item.offer.supplierOrganizationId)).size !== 1) {
      throw new ConflictException('Рассчитайте каждое отправление поставщика отдельно.');
    }
    const address = await this.prisma.address.findFirst({ where: { id: input.addressId, organizationId: actor.organizationId } });
    if (!address) throw new NotFoundException('Адрес получения не найден.');
    if (address.version !== input.addressVersion) throw stale();
    if (!address.line1.trim()) throw new ConflictException('Заполните адрес получения.');
    const to = this.coordinates(address);
    const supplier = items[0].offer.supplierOrganizationId;
    const [policy] = await deliveryPolicies(this.prisma, [supplier]);
    if (!policy || !supplierDeliveryPolicySchema.parse(policy.policy).yandexEnabled) throw new ConflictException('Поставщик не подключил Яндекс Доставку.');
    const quantities = new Map<string, Prisma.Decimal>();
    for (const item of items) {
      quantities.set(item.offerId, (quantities.get(item.offerId) ?? new Prisma.Decimal(0)).plus(item.quantity));
      const gift = (item.pricingSnapshot as { promotion?: { gift?: { offerId: string; quantity: string } } })?.promotion?.gift;
      if (gift) quantities.set(gift.offerId, (quantities.get(gift.offerId) ?? new Prisma.Decimal(0)).plus(gift.quantity));
    }
    const ids = [...quantities.keys()].sort();
    const rows = await this.prisma.$queryRaw<Array<{ offerId: string; version: number; package: unknown }>>(Prisma.sql`
      SELECT "offerId","version","package" FROM "SupplierShippingPackage"
      WHERE "organizationId"=${supplier}::uuid AND "offerId" IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))})`);
    const lines = ids.map(offerId => {
      const row = rows.find(value => value.offerId === offerId);
      const parsed = transportPackageSchema.safeParse(row?.package);
      if (!row || !parsed.success) throw new ConflictException('Поставщик должен заполнить транспортную упаковку всех товаров и подарков.');
      return { offerId, version: row.version, quantity: quantities.get(offerId)!.toString(), package: parsed.data };
    });
    const warehouseId = lines[0].package.warehouseId;
    if (lines.some(line => line.package.warehouseId !== warehouseId)) throw new ConflictException('Рассчитайте отправления с разных складов отдельно.');
    const warehouse = await this.prisma.warehouse.findFirst({ where: { id: warehouseId, supplierOrganizationId: supplier, status: 'ACTIVE' } });
    if (!warehouse?.addressLine?.trim()) throw new ConflictException('Поставщик должен заполнить адрес склада.');
    const from = this.coordinates(warehouse);
    const packages = shippingParcels(lines).map(box => ({ weightGrams: box.weight, lengthCm: box.length, widthCm: box.width, heightCm: box.height, quantity: 1 }));
    const fingerprint = createHash('sha256').update(JSON.stringify({ input,
      items: items.map(item => [item.offerId, item.quantity.toString(), item.totalPriceMinor.toString(), item.offer.version, item.pricingSnapshot]),
      lines, address, warehouse, policy })).digest('hex');
    return { from, to, packages, warehouseId, fingerprint };
  }

  async estimate(cartId: string, input: YandexCartInput, actor: Actor) {
    const source = await this.source(cartId, input, actor);
    if (!this.yandex.enabled()) throw new ServiceUnavailableException('Яндекс Доставка временно недоступна.');
    const tariffs = await this.yandex.tariffs({ coordinates: source.from });
    if (!tariffs.some(tariff => tariff.name === input.tariff)) throw new ConflictException('Выбранный тариф недоступен для склада отправления.');
    const estimate = await this.yandex.estimate({ from: source.from, to: source.to, packages: source.packages, tariff: input.tariff, ...(input.cargoType ? { cargoType: input.cargoType } : {}) });
    const current = await this.source(cartId, input, actor);
    if (source.fingerprint !== current.fingerprint) throw stale();
    return yandexCartEstimateSchema.parse({ ...estimate, cartVersion: input.expectedVersion, addressId: input.addressId,
      addressVersion: input.addressVersion, warehouseId: source.warehouseId, offerIds: input.offerIds, fingerprint: source.fingerprint });
  }
}
