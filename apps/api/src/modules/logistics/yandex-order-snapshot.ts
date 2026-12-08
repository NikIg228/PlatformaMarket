import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { deliveryAddressFieldsSchema, supplierDeliveryPolicySchema, transportPackageSchema } from '@marketplace/schemas';
import type { PrismaService } from '../../platform/prisma/prisma.service';
import type { ClaimActor } from './yandex-claim-state';
import { shippingParcels } from './cart-delivery-packing';
import { deliveryPolicies } from './delivery-availability';

// Read only from the saved order. This is not a public checkout input or a price guarantee.
const savedSelection = z.object({
  method: z.literal('YANDEX'), addressId: z.uuid(), tariff: z.enum(['courier', 'express', 'cargo']),
  cargoType: z.enum(['van', 'lcv_m', 'lcv_l', 'lcv_xl']).optional(),
}).strict().refine(value => (value.tariff === 'cargo') === Boolean(value.cargoType));
const contactSchema = z.object({ contactName: z.string().trim().min(1).max(200), phone: z.string().regex(/^\+[1-9]\d{7,14}$/) });
const money = (value: bigint) => `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`;

export class YandexOrderSnapshotSource {
  constructor(private readonly prisma: PrismaService) {}

  async read(orderId: string, warehouseId: string, actor: ClaimActor) {
    if (!actor.actorId || !actor.organizationId) throw new NotFoundException('Заказ не найден.');
    const order = await this.prisma.supplierOrder.findFirst({
      where: { id: orderId, supplierOrganizationId: actor.organizationId },
      include: { items: { orderBy: { id: 'asc' } } },
    });
    if (!order) throw new NotFoundException('Заказ не найден.');
    const selection = savedSelection.safeParse(order.deliveryRequest);
    if (!selection.success || order.currency !== 'KZT' || order.proposalState !== 'AGREED'
      || ['CANCELLED', 'REJECTED'].includes(order.status)) throw new ConflictException('Доставка Яндексом не согласована.');
    const [policy] = await deliveryPolicies(this.prisma, [actor.organizationId]);
    if (!policy || !supplierDeliveryPolicySchema.parse(policy.policy).yandexEnabled) throw new ConflictException('Поставщик отключил Яндекс Доставку.');
    const [warehouse, address, sender, recipient] = await Promise.all([
      this.prisma.warehouse.findFirst({ where: { id: warehouseId, supplierOrganizationId: actor.organizationId, status: 'ACTIVE' } }),
      this.prisma.address.findFirst({ where: { id: selection.data.addressId, organizationId: order.buyerOrganizationId }, include: { city: true, country: true } }),
      this.prisma.organizationProfile.findUnique({ where: { organizationId: actor.organizationId } }),
      this.prisma.organizationProfile.findUnique({ where: { organizationId: order.buyerOrganizationId } }),
    ]);
    if (!warehouse?.addressLine?.trim() || !address?.line1?.trim()) throw new ConflictException('Проверьте адреса отправления и получения.');
    const from = this.point(warehouse), to = this.point(address);
    const pickupDetails = deliveryAddressFieldsSchema.safeParse(warehouse.deliveryDetails);
    const receivingDetails = deliveryAddressFieldsSchema.safeParse(address.deliveryDetails);
    const senderContact = contactSchema.safeParse(pickupDetails.success ? pickupDetails.data : sender), recipientContact = contactSchema.safeParse(receivingDetails.success ? receivingDetails.data : recipient);
    if (!senderContact.success || !recipientContact.success) throw new ConflictException('Заполните имя и телефон отправителя и получателя.');
    const items = order.items.filter(item => item.warehouseId === warehouseId && item.status === 'CONFIRMED' && item.acceptedQuantity.gt(0));
    if (!items.length) throw new ConflictException('Нет подтверждённых товаров для этого склада.');
    const ids = [...new Set(items.map(item => item.offerId))];
    const rows = await this.prisma.$queryRaw<Array<{ offerId: string; version: number; package: unknown }>>(Prisma.sql`
      SELECT "offerId","version","package" FROM "SupplierShippingPackage"
      WHERE "organizationId"=${actor.organizationId}::uuid AND "offerId" IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))})`);
    const lines = items.map(item => {
      const row = rows.find(value => value.offerId === item.offerId);
      const pack = transportPackageSchema.safeParse(row?.package);
      if (!row || !pack.success || pack.data.warehouseId !== warehouseId) throw new ConflictException('Проверьте упаковку всех товаров и подарков.');
      return { itemId: item.id, offerId: item.offerId, quantity: item.acceptedQuantity.toString(),
        unitPriceMinor: item.unitPriceMinor.toString(), version: row.version, package: pack.data };
    });
    const requestItems = lines.flatMap(line => {
      const boxes = shippingParcels([line]);
      if (!/^\d+$/.test(line.unitPriceMinor)) throw new ConflictException('Некорректная стоимость товара.');
      const value = BigInt(line.unitPriceMinor) * BigInt(line.quantity);
      return boxes.map((box, index) => ({
        extra_id: `${line.itemId}:${index + 1}`, title: `Упаковка ${index + 1}`, quantity: 1,
        pickup_point: 1, dropoff_point: 2, weight: box.weight / 1000,
        size: { length: box.length / 100, width: box.width / 100, height: box.height / 100 },
        cost_currency: 'KZT', cost_value: money(value / BigInt(boxes.length) + (BigInt(index) < value % BigInt(boxes.length) ? 1n : 0n)),
      }));
    });
    if (requestItems.length > 20) throw new ConflictException('Для отправления требуется уточнить упаковку.');
    const request = {
      items: requestItems,
      route_points: [
        { point_id: 1, visit_order: 1, type: 'source', address: { fullname: warehouse.addressLine, coordinates: from, ...(pickupDetails.success && pickupDetails.data.instructions ? { comment: pickupDetails.data.instructions } : {}) }, contact: { name: senderContact.data.contactName, phone: senderContact.data.phone } },
        { point_id: 2, visit_order: 2, type: 'destination', address: { fullname: [address.country?.nameRu, address.city?.nameRu, address.line1, address.line2].filter(Boolean).join(', '), coordinates: to, ...(receivingDetails.success && receivingDetails.data.instructions ? { comment: receivingDetails.data.instructions } : {}) }, contact: { name: recipientContact.data.contactName, phone: recipientContact.data.phone }, external_order_id: order.orderNumber },
      ],
      client_requirements: { taxi_class: selection.data.tariff, ...(selection.data.cargoType ? { cargo_type: selection.data.cargoType } : {}) },
      skip_door_to_door: false,
    };
    const conditionsHash = createHash('sha256').update(JSON.stringify({ request, lines,
      selection: selection.data, policy, agreement: order.agreedProposalSnapshot,
      deliveryAmountMinor: order.deliveryAmountMinor.toString(), deliveryRecipient: order.deliveryRecipient,
      warehouseVersion: warehouse.version, addressVersion: address.version })).digest('hex');
    return { orderId, warehouseId, expectedOrderVersion: order.version, conditionsHash, request };
  }

  private point(value: { longitude: Prisma.Decimal | null; latitude: Prisma.Decimal | null; geoStatus: string }): [number, number] {
    if (value.longitude === null || value.latitude === null || value.geoStatus === 'REJECTED') throw new ConflictException('Уточните координаты адреса.');
    const longitude = Number(value.longitude), latitude = Number(value.latitude);
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(longitude) > 180 || Math.abs(latitude) > 90) throw new ConflictException('Уточните координаты адреса.');
    return [longitude, latitude];
  }
}
