import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PrismaClient, type Prisma } from '@prisma/client';
import { expect, it } from 'vitest';
import { DeliveryAddressSettingsService } from './delivery-address-settings.service';
import type { PrismaService } from '../../platform/prisma/prisma.service';

it.skipIf(!process.env.POSTGRES_TEST_DATABASE_URL)('delivery settings upgrade, tenant, concurrent save, replay and transactional rollback', async () => {
  const target = new URL(process.env.POSTGRES_TEST_DATABASE_URL!);
  expect(['localhost', '127.0.0.1']).toContain(target.hostname);
  expect(target.pathname).toBe('/dentmarket_audit_20260914');
  expect(process.env.DATABASE_URL).toBe(process.env.POSTGRES_TEST_DATABASE_URL);
  const db = new PrismaClient(), id = randomUUID();
  const service = new DeliveryAddressSettingsService(db as unknown as PrismaService);
  try {
    const rollback = new Error('ROLLBACK');
    const migration = await readFile('prisma/migrations/20261123220000_delivery_address_details/migration.sql', 'utf8');
    try { await db.$transaction(async tx => {
      const schema = `delivery_upgrade_${process.pid}`;
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      for (const name of ['Address', 'Warehouse']) {
        await tx.$executeRawUnsafe(`CREATE TABLE "${name}" ("id" TEXT)`);
        await tx.$executeRawUnsafe(`INSERT INTO "${name}" VALUES ('preserved')`);
      }
      for (const sql of migration.split(';').filter(value => value.trim())) await tx.$executeRawUnsafe(sql);
      expect(await tx.$queryRawUnsafe('SELECT * FROM "Address"')).toEqual([{ id: 'preserved', deliveryDetails: null }]);
      throw rollback;
    }); } catch (cause) { if (cause !== rollback) throw cause; }
    const supplier = await db.supplierProfile.findFirstOrThrow();
    const city = await db.city.findFirstOrThrow();
    const actor = { actorId: randomUUID(), organizationId: supplier.organizationId };
    const fields = { name: 'Изолированная проверка адреса', cityId: city.id, street: 'Абая', house: '10', building: '', entrance: '', floor: '', office: '', intercom: '', postalCode: '', contactName: 'Тест', phone: '+77001234567', hours: '10:00–18:00', instructions: '' };
    const input = { id, kind: 'WAREHOUSE' as const, expectedVersion: 0, fields, makeDefault: false };
    await service.save(input, actor); await service.save(input, actor);
    expect(await db.warehouse.count({ where: { id } })).toBe(1);
    expect(await db.auditLog.count({ where: { entityId: id } })).toBe(1);
    await db.warehouse.update({ where: { id }, data: { latitude: 43.25, longitude: 76.95, geoStatus: 'VERIFIED' } });
    const update = { ...input, expectedVersion: 1, fields: { ...fields, contactName: 'Изменён' } };
    const result = await Promise.allSettled([service.save(update, actor), service.save(update, actor)]);
    expect(result.filter(value => value.status === 'fulfilled')).toHaveLength(1);
    expect(result.filter(value => value.status === 'rejected')).toHaveLength(1);
    expect((await db.warehouse.findUniqueOrThrow({ where: { id } })).latitude?.toString()).toBe('43.25');
    await expect(service.save({ ...update, expectedVersion: 2 }, { ...actor, organizationId: randomUUID() })).rejects.toThrow('Поставщик');
    const broken = new Proxy(db, { get(target, key) {
      if (key === '$transaction') return (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) => db.$transaction(tx => fn(new Proxy(tx, { get(client, property) {
        if (property === 'auditLog') return { create: async () => { throw new Error('audit unavailable'); } };
        const value = Reflect.get(client, property); return typeof value === 'function' ? value.bind(client) : value;
      } })));
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    await expect(new DeliveryAddressSettingsService(broken as unknown as PrismaService).save({ ...input, expectedVersion: 2, fields: { ...fields, house: '11' } }, actor)).rejects.toThrow('audit unavailable');
    expect((await db.warehouse.findUniqueOrThrow({ where: { id } })).version).toBe(2);
    await service.save({ ...input, expectedVersion: 2, fields: { ...fields, house: '11' } }, actor);
    expect(await db.warehouse.findUniqueOrThrow({ where: { id } })).toMatchObject({ latitude: null, longitude: null, geoStatus: 'UNVERIFIED' });
    expect((await service.list(actor)).find(row => row.id === id)).toMatchObject({ fields: { house: '11' }, routingReady: false });
  } finally {
    await db.auditLog.deleteMany({ where: { entityId: id } });
    await db.warehouse.deleteMany({ where: { id } });
    await db.$disconnect();
  }
}, 30000);
