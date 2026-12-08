import { describe, expect, it, vi } from 'vitest';
import { deliveryAddressFieldsSchema, saveDeliveryAddressSchema, type SaveDeliveryAddress } from '@marketplace/schemas';
import { DeliveryAddressSettingsService } from './delivery-address-settings.service';

const id = '11111111-1111-4111-8111-111111111111';
const actor = { actorId: id, organizationId: id };
const fields = { name: 'Клиника', cityId: id, street: 'Абая', house: '10', building: '', entrance: '', floor: '', office: '', intercom: '', postalCode: '', contactName: 'Получатель', phone: '+77001234567', hours: 'Пн–Пт 10:00–18:00', instructions: '' };
const input: SaveDeliveryAddress = { id, kind: 'ADDRESS', expectedVersion: 1, fields, makeDefault: false };
function setup(row: unknown = { id, version: 1, cityId: id, line1: 'Абая, 10', line2: null, legalProfiles: [], deliveryDetails: fields }) {
  const tx = { $queryRaw: vi.fn(), city: { findUnique: vi.fn().mockResolvedValue({ id, regionId: id, nameRu: 'Алматы', region: { countryId: id } }) },
    organizationProfile: { findUnique: vi.fn().mockResolvedValue({ deliveryAddressId: id }), update: vi.fn() }, organization: { update: vi.fn() },
    address: { findFirst: vi.fn().mockResolvedValue(row), updateMany: vi.fn().mockResolvedValue({ count: 1 }), create: vi.fn() },
    warehouse: { findFirst: vi.fn().mockResolvedValue(row), updateMany: vi.fn().mockResolvedValue({ count: 1 }), create: vi.fn() },
    supplierProfile: { findUnique: vi.fn().mockResolvedValue({ organizationId: id }) }, auditLog: { create: vi.fn() } };
  const service = new DeliveryAddressSettingsService({ $transaction: async (fn: (value: typeof tx) => unknown) => fn(tx) } as never);
  vi.spyOn(service, 'list').mockResolvedValue([]);
  return { service, tx };
}
describe('delivery address settings', () => {
  it('rejects coordinates and incomplete addresses in the public write contract', () => {
    expect(saveDeliveryAddressSchema.safeParse({ ...input, latitude: 43 }).success).toBe(false);
    expect(deliveryAddressFieldsSchema.safeParse({ ...fields, house: '' }).success).toBe(false);
    expect(deliveryAddressFieldsSchema.safeParse({ ...fields, phone: '123' }).success).toBe(false);
    expect(deliveryAddressFieldsSchema.safeParse({ ...fields, cityId: 'Алматы' }).success).toBe(false);
  });
  it('preserves coordinates for contact-only edits and increments version', async () => {
    const { service, tx } = setup(); await service.save({ ...input, fields: { ...fields, contactName: 'Другой' } }, actor);
    const data = tx.address.updateMany.mock.calls[0][0].data;
    expect(data).not.toHaveProperty('latitude'); expect(data.version).toEqual({ increment: 1 });
    expect(tx.auditLog.create).toHaveBeenCalledOnce();
  });
  it('invalidates routing when the house changes', async () => {
    const { service, tx } = setup(); await service.save({ ...input, fields: { ...fields, house: '11' } }, actor);
    expect(tx.address.updateMany.mock.calls[0][0].data).toMatchObject({ latitude: null, longitude: null, geoStatus: 'UNVERIFIED' });
  });
  it('rejects stale versions without writes', async () => {
    const { service, tx } = setup(); await expect(service.save({ ...input, expectedVersion: 2 }, actor)).rejects.toThrow('изменился');
    expect(tx.address.updateMany).not.toHaveBeenCalled();
  });
  it('never edits a legal address', async () => {
    const { service, tx } = setup({ version: 1, legalProfiles: [{ organizationId: id }] });
    await expect(service.save(input, actor)).rejects.toThrow('Юридический'); expect(tx.address.updateMany).not.toHaveBeenCalled();
  });
  it('tenant-scopes lookup and mutation', async () => {
    const { service, tx } = setup(null); await expect(service.save(input, actor)).rejects.toThrow('не найден');
    expect(tx.address.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id, organizationId: id } }));
    expect(tx.address.create).not.toHaveBeenCalled();
  });
  it('creates a precise address and sets the receiving default without touching legal address', async () => {
    const { service, tx } = setup(null); await service.save({ ...input, expectedVersion: 0, makeDefault: true }, actor);
    expect(tx.address.create.mock.calls[0][0].data).toMatchObject({ id, organizationId: id, line1: 'Абая, 10' });
    expect(tx.organizationProfile.update.mock.calls[0][0].data).toEqual({ deliveryAddressId: id });
  });
  it('does not duplicate successful create retries', async () => {
    const { service, tx } = setup(); await service.save({ ...input, expectedVersion: 0 }, actor);
    expect(tx.address.create).not.toHaveBeenCalled(); expect(tx.address.updateMany).not.toHaveBeenCalled();
  });
  it('requires an actual supplier to create a warehouse', async () => {
    const { service, tx } = setup(null); tx.supplierProfile.findUnique.mockResolvedValue(null as never);
    await expect(service.save({ ...input, kind: 'WAREHOUSE', expectedVersion: 0 }, actor)).rejects.toThrow('Поставщик');
    expect(tx.warehouse.create).not.toHaveBeenCalled();
  });
  it('creates a warehouse with complete pickup address and contacts', async () => {
    const { service, tx } = setup(null); await service.save({ ...input, kind: 'WAREHOUSE', expectedVersion: 0 }, actor);
    expect(tx.warehouse.create.mock.calls[0][0].data).toMatchObject({ supplierOrganizationId: id, addressLine: 'Алматы, Абая, 10', deliveryDetails: fields });
    expect(tx.warehouse.create.mock.calls[0][0].data.code).toMatch(/^[A-Z0-9][A-Z0-9_-]{1,31}$/);
  });
});
