import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { YandexOrderSnapshotSource } from './yandex-order-snapshot';

const supplier = '11111111-1111-4111-8111-111111111111';
const buyer = '22222222-2222-4222-8222-222222222222';
const warehouseId = '33333333-3333-4333-8333-333333333333';
const actor = { organizationId: supplier, actorId: supplier };
function fixture() {
  const item = { id: 'line', warehouseId, offerId: supplier, status: 'CONFIRMED', acceptedQuantity: new Prisma.Decimal(3), unitPriceMinor: new Prisma.Decimal(101) };
  const order = { id: supplier, orderNumber: 'SO-TEST', version: 4, buyerOrganizationId: buyer, currency: 'KZT', proposalState: 'AGREED', status: 'READY_TO_SHIP', deliveryRequest: { method: 'YANDEX', addressId: buyer, tariff: 'express' }, agreedProposalSnapshot: {}, deliveryAmountMinor: new Prisma.Decimal(10000), deliveryRecipient: 'PLATFORMA', items: [item] };
  const address = { version: 1, line1: 'Алматы, адрес', line2: null, latitude: new Prisma.Decimal(43.2), longitude: new Prisma.Decimal(76.9), geoStatus: 'UNVERIFIED' };
  const warehouse = { ...address, addressLine: 'Алматы, склад' };
  const contact = { contactName: 'Контакт', phone: '+77000000000' };
  const policy = { supplierOrganizationId: supplier, version: 1, policy: { methods: [], pickupHours: '', supplierTerms: '', yandexEnabled: true } };
  const packages = [{ offerId: supplier, version: 1, package: { warehouseId, unitsPerPackage: 2, weight: 1000, length: 20, width: 10, height: 10 } }];
  const db = { supplierOrder: { findFirst: vi.fn(async () => order) }, warehouse: { findFirst: vi.fn(async () => warehouse) }, address: { findFirst: vi.fn(async () => address) }, organizationProfile: { findUnique: vi.fn(async () => contact) }, $queryRaw: vi.fn(async (sql: {sql: string}) => sql.sql.includes('SupplierDeliverySettings') ? [policy] : packages) };
  return { source: new YandexOrderSnapshotSource(db as never), db, order, item, address, warehouse, contact, policy, packages };
}
describe('server-owned Yandex order snapshot', () => {
  it('uses location contacts and courier instructions, while still requiring resolved coordinates', async () => {
    const f = fixture();
    const details = { name: 'Адрес', cityId: buyer, street: 'Абая', house: '10', building: '', entrance: '', floor: '', office: '', intercom: '', postalCode: '', contactName: 'Сотрудник на месте', phone: '+77001234567', hours: '', instructions: 'Вход со двора' };
    Object.assign(f.address, { deliveryDetails: details, city: { nameRu: 'Алматы' }, country: { nameRu: 'Казахстан' } });
    Object.assign(f.warehouse, { deliveryDetails: { ...details, contactName: 'Кладовщик' } });
    const result = await f.source.read(supplier, warehouseId, actor);
    expect(result.request.route_points[0].contact.name).toBe('Кладовщик');
    expect(result.request.route_points[1]).toMatchObject({ contact: { name: 'Сотрудник на месте' }, address: { comment: 'Вход со двора' } });
    expect(result.request.route_points[1].address.fullname).toContain('Казахстан, Алматы');
    Object.assign(f.address, { latitude: null });
    await expect(f.source.read(supplier, warehouseId, actor)).rejects.toThrow('координаты');
  });
  it('binds tenant, actual warehouse, buyer address and exact parcel declared value', async () => {
    const f = fixture(); const result = await f.source.read(supplier, warehouseId, actor);
    expect(f.db.supplierOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: supplier, supplierOrganizationId: supplier } }));
    expect(f.db.address.findFirst).toHaveBeenCalledWith({ where: { id: buyer, organizationId: buyer }, include: { city: true, country: true } });
    expect(result.request.items.map(item => item.cost_value)).toEqual(['1.52', '1.51']);
    expect(result.request.route_points[0].address.coordinates).toEqual([76.9, 43.2]);
    expect(result.conditionsHash).toMatch(/^[a-f0-9]{64}$/);
  });
  it.each(['quantity', 'packaging', 'address', 'warehouse', 'contact', 'tariff', 'price', 'agreement'])(
    'invalidates changed %s without changing stable order identity', async change => {
      const f = fixture(); const before = await f.source.read(supplier, warehouseId, actor);
      if (change === 'quantity') f.item.acceptedQuantity = new Prisma.Decimal(2);
      if (change === 'packaging') f.packages[0].package.weight++;
      if (change === 'address') f.address.line1 += ' другой';
      if (change === 'warehouse') f.warehouse.version++;
      if (change === 'contact') f.contact.phone = '+77000000001';
      if (change === 'tariff') f.order.deliveryRequest.tariff = 'courier';
      if (change === 'price') f.order.deliveryAmountMinor = new Prisma.Decimal(20000);
      if (change === 'agreement') f.order.agreedProposalSnapshot = { version: 2 };
      const after = await f.source.read(supplier, warehouseId, actor);
      expect(after.conditionsHash).not.toBe(before.conditionsHash); expect(after.orderId).toBe(before.orderId);
    },
  );
  it('rejects foreign order before reading addresses or contacts', async () => {
    const f = fixture(); f.db.supplierOrder.findFirst.mockResolvedValue(null as never);
    await expect(f.source.read(supplier, warehouseId, actor)).rejects.toThrow('не найден');
    expect(f.db.organizationProfile.findUnique).not.toHaveBeenCalled();
  });
  it.each(['disabled', 'unagreed', 'missing-address', 'missing-package', 'wrong-warehouse', 'missing-contact', 'fractional'])(
    'rejects %s before creating a request', async invalid => {
      const f = fixture();
      if (invalid === 'disabled') f.policy.policy.yandexEnabled = false;
      if (invalid === 'unagreed') f.order.proposalState = 'NONE';
      if (invalid === 'missing-address') f.db.address.findFirst.mockResolvedValue(null as never);
      if (invalid === 'missing-package') f.packages.length = 0;
      if (invalid === 'wrong-warehouse') f.packages[0].package.warehouseId = buyer;
      if (invalid === 'missing-contact') f.contact.phone = '';
      if (invalid === 'fractional') f.item.acceptedQuantity = new Prisma.Decimal('1.5');
      await expect(f.source.read(supplier, warehouseId, actor)).rejects.toThrow();
    },
  );
  it('includes separately stored gifts and rejects missing gift packaging', async () => {
    const f = fixture(); f.order.items.push({ ...f.item, id: 'gift', offerId: buyer, unitPriceMinor: new Prisma.Decimal(0) });
    await expect(f.source.read(supplier, warehouseId, actor)).rejects.toThrow('упаковку');
    f.packages.push({ ...f.packages[0], offerId: buyer });
    expect((await f.source.read(supplier, warehouseId, actor)).request.items).toHaveLength(4);
  });
});
