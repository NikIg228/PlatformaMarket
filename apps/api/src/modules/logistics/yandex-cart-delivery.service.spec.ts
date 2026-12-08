import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { YandexCartDeliveryService } from './yandex-cart-delivery.service';
const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const actor = { organizationId: id, actorId: id };
const input = { expectedVersion: 1, addressId: id, addressVersion: 1, offerIds: [id], tariff: 'express' as const };
function fixture() {
  const item = { offerId: id, quantity: new Prisma.Decimal(2), totalPriceMinor: 12345n, pricingSnapshot: {} as unknown,
    offer: { supplierOrganizationId: other, version: 1 } };
  const cart = { version: 1, currency: 'KZT', status: 'DRAFT', items: [item] };
  const address = { id, version: 1, line1: 'Алматы, адрес получения', longitude: new Prisma.Decimal(76.95), latitude: new Prisma.Decimal(43.25), geoStatus: 'UNVERIFIED' };
  const warehouse = { ...address, id: other, addressLine: 'Алматы, склад' };
  const rows = [{ offerId: id, version: 1, package: { warehouseId: other, fromCityCode: 1, fromCityName: 'Алматы', unitsPerPackage: 1, weight: 1000, length: 20, width: 15, height: 10 } }];
  const policy = { supplierOrganizationId: other, version: 1, policy: { methods: [], pickupHours: '', supplierTerms: '', yandexEnabled: true } };
  const db = { cart: { findFirst: vi.fn(async () => cart) }, address: { findFirst: vi.fn(async () => address), findMany: vi.fn(async () => [address]) }, warehouse: { findFirst: vi.fn(async () => warehouse) }, $queryRaw: vi.fn(async (query: {sql: string}) => query.sql.includes('SupplierDeliverySettings') ? [policy] : rows) };
  const provider = { enabled: () => true, tariffs: vi.fn(async () => [{ name: 'express', title: 'Экспресс' }]),
    estimate: vi.fn(async (_input?: unknown) => ({ provider: 'YANDEX', kind: 'estimate', payable: false, currency: 'KZT', amountMinor: '12345', tariff: 'express', calculatedAt: new Date().toISOString() })) };
  const service = new YandexCartDeliveryService(db as never, provider as never);
  return { service, db, provider, cart, item, address, warehouse, rows, policy };
}
describe('Yandex cart calculation with saved coordinates', () => {
  it('reports readiness without carrier calls and preserves missing-address recovery', async () => {
    const f = fixture();
    expect(await f.service.context(id, actor)).toMatchObject({ enabled: true, shipments: [{ eligible: true }] });
    f.address.geoStatus = 'REJECTED';
    expect(await f.service.context(id, actor)).toMatchObject({ addresses: [{ ready: false }], shipments: [{ eligible: false }] });
    expect(f.provider.tariffs).not.toHaveBeenCalled(); expect(f.provider.estimate).not.toHaveBeenCalled();
  });
  it('uses owned saved address, warehouse and trusted parcels; never makes estimate payable', async () => {
    const f = fixture();
    expect(await f.service.estimate(id, input, actor)).toMatchObject({ payable: false, amountMinor: '12345', cartVersion: 1 });
    expect(f.db.cart.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id, buyerOrganizationId: id } }));
    expect(f.db.address.findFirst).toHaveBeenCalledWith({ where: { id, organizationId: id } });
    expect(f.db.warehouse.findFirst).toHaveBeenCalledWith({ where: { id: other, supplierOrganizationId: other, status: 'ACTIVE' } });
    expect(f.provider.estimate.mock.calls[0][0]).toMatchObject({ to: [76.95, 43.25], packages: [{ quantity: 1, weightGrams: 1000, lengthCm: 20, widthCm: 15, heightCm: 10 }, { quantity: 1, weightGrams: 1000, lengthCm: 20, widthCm: 15, heightCm: 10 }] });
  });
  it('denies foreign carts before addresses or provider', async () => {
    const f = fixture(); f.db.cart.findFirst.mockResolvedValue(null as never);
    await expect(f.service.estimate(id, input, actor)).rejects.toThrow('Черновик не найден');
    expect(f.db.address.findFirst).not.toHaveBeenCalled(); expect(f.provider.tariffs).not.toHaveBeenCalled();
  });
  it('denies foreign destination before provider', async () => {
    const f = fixture(); f.db.address.findFirst.mockResolvedValue(null as never);
    await expect(f.service.estimate(id, input, actor)).rejects.toThrow('Адрес получения не найден');
    expect(f.provider.tariffs).not.toHaveBeenCalled();
  });
  it('rejects stale address and stale cart', async () => {
    const f = fixture();
    await expect(f.service.estimate(id, { ...input, addressVersion: 2 }, actor)).rejects.toThrow('изменились');
    await expect(f.service.estimate(id, { ...input, expectedVersion: 2 }, actor)).rejects.toThrow('изменились');
    expect(f.provider.tariffs).not.toHaveBeenCalled();
  });
  it('rejects foreign and duplicate offer scopes', async () => {
    const f = fixture();
    for (const offerIds of [[other], [id, id], []]) await expect(f.service.estimate(id, { ...input, offerIds }, actor)).rejects.toThrow();
    expect(f.provider.tariffs).not.toHaveBeenCalled();
  });
  it('requires packaging for gifts as well as purchased items', async () => {
    const f = fixture(); f.item.pricingSnapshot = { promotion: { gift: { offerId: other, quantity: '1' } } };
    await expect(f.service.estimate(id, input, actor)).rejects.toThrow('упаковку всех товаров и подарков');
    f.rows.push({ ...f.rows[0], offerId: other });
    await f.service.estimate(id, input, actor);
    expect(f.provider.estimate.mock.calls[0][0]).toMatchObject({ packages: expect.any(Array) });
  });
  it('rejects missing and rejected coordinates before carrier requests', async () => {
    const f = fixture(); f.address.latitude = null as never;
    await expect(f.service.estimate(id, input, actor)).rejects.toThrow('координаты');
    f.address.latitude = new Prisma.Decimal(43); f.warehouse.geoStatus = 'REJECTED';
    await expect(f.service.estimate(id, input, actor)).rejects.toThrow('координаты');
    expect(f.provider.tariffs).not.toHaveBeenCalled();
  });
  it('does not return old estimate after cart or warehouse changes during request', async () => {
    for (const field of ['cart', 'warehouse'] as const) {
      const f = fixture(); const original = f.provider.estimate.getMockImplementation()!;
      f.provider.estimate.mockImplementation(async () => { const result = await original(); f[field].version++; return result; });
      await expect(f.service.estimate(id, input, actor)).rejects.toThrow('изменились');
    }
  });
  it('rejects tariffs unavailable at origin', async () => {
    const f = fixture(); f.provider.tariffs.mockResolvedValue([]);
    await expect(f.service.estimate(id, input, actor)).rejects.toThrow('тариф недоступен');
    expect(f.provider.estimate).not.toHaveBeenCalled();
  });
  it('requires explicit supplier opt-in and rejects disabling during calculation', async () => {
    const f = fixture(); f.policy.policy.yandexEnabled = false;
    await expect(f.service.estimate(id, input, actor)).rejects.toThrow('не подключил');
    expect(f.provider.tariffs).not.toHaveBeenCalled();
  });
  it('does not require CDEK city codes for Yandex packaging', async () => {
    const f = fixture(); delete (f.rows[0].package as Partial<typeof f.rows[0]['package']>).fromCityCode;
    await expect(f.service.estimate(id, input, actor)).resolves.toMatchObject({ payable: false });
  });
});
