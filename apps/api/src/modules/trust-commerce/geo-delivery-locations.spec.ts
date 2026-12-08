import { describe, it, expect, vi } from 'vitest';
import { GeoCommerceService } from './geo-commerce.service';
import { updateGeoPointSchema, deliveryLocationsSchema } from '@marketplace/schemas';

describe('delivery coordinates', () => {
  it('lists only owned addresses and active owned warehouses with numeric coordinates', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const point = { id, latitude: '43.25', longitude: '76.95', version: 2, geoStatus: 'PENDING' };
    const db = { address: { findMany: vi.fn().mockResolvedValue([{ ...point, line1: 'Address' }]) },
      warehouse: { findMany: vi.fn().mockResolvedValue([{ ...point, name: 'Warehouse', addressLine: 'Street' }]) } };
    const result = await new GeoCommerceService(db as never).deliveryLocations({ organizationId: id, actorId: id });
    expect(db.address.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: id } }));
    expect(db.warehouse.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { supplierOrganizationId: id, status: 'ACTIVE' } }));
    expect(deliveryLocationsSchema.parse(result).map(p => p.latitude)).toEqual([43.25, 43.25]);
  });
  it('rejects invalid coordinates and requires a version', () => {
    for (const input of [{ latitude: 91, longitude: 76, version: 1 }, { latitude: 43, longitude: -181, version: 1 }, { latitude: 43, longitude: 76 }]) {
      expect(updateGeoPointSchema.safeParse(input).success).toBe(false);
    }
  });
  it('does not write a foreign address or warehouse', async () => {
    const updateMany = vi.fn();
    const db = { address: { findUnique: vi.fn().mockResolvedValue({ organizationId: 'foreign' }), updateMany },
      warehouse: { findUnique: vi.fn().mockResolvedValue({ supplierOrganizationId: 'foreign' }), updateMany },
      organizationCapability: { findUnique: vi.fn().mockResolvedValue(null) } };
    const service = new GeoCommerceService(db as never), input = { latitude: 43, longitude: 76, version: 1 }, actor = { organizationId: 'own', actorId: 'actor' };
    await expect(service.updateAddress('id', input, actor)).rejects.toThrow('not found');
    await expect(service.updateWarehouse('id', input, actor)).rejects.toThrow('not found');
    expect(updateMany).not.toHaveBeenCalled();
  });
});
