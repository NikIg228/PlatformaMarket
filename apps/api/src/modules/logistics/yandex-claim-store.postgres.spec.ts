import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PrismaClient, type Prisma } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import type { PrismaService } from '../../platform/prisma/prisma.service';
import { PostgresYandexClaimStore } from './yandex-claim-store';
import { YandexClaimLifecycle } from './yandex-claim-lifecycle';
import type { ClaimObservation } from './yandex-claim-state';

it.skipIf(!process.env.POSTGRES_TEST_DATABASE_URL)('Yandex PostgreSQL migration, tenant, replay, leases, stale response and audit rollback', async () => {
  const target = new URL(process.env.POSTGRES_TEST_DATABASE_URL!);
  expect(['localhost', '127.0.0.1']).toContain(target.hostname);
  expect(target.pathname).toBe('/dentmarket_audit_20260914');
  expect(process.env.DATABASE_URL).toBe(process.env.POSTGRES_TEST_DATABASE_URL);
  const db = new PrismaClient(); const ids: string[] = [];
  const store = new PostgresYandexClaimStore(db as unknown as PrismaService);
  try {
    const migration = await readFile('prisma/migrations/20261123210000_yandex_delivery_attempts/migration.sql', 'utf8');
    const rollback = new Error('ROLLBACK_UPGRADE');
    try { await db.$transaction(async tx => {
      const schema = `yandex_upgrade_${process.pid}`;
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      await tx.$executeRawUnsafe('CREATE TABLE "SupplierOrder" ("id" UUID PRIMARY KEY, "preserved" TEXT)');
      await tx.$executeRawUnsafe("INSERT INTO \"SupplierOrder\" VALUES ('10000000-0000-4000-8000-000000000001','legacy')");
      for (const statement of migration.split(';').filter(part => part.trim())) await tx.$executeRawUnsafe(statement);
      expect(await tx.$queryRawUnsafe('SELECT "preserved" FROM "SupplierOrder"')).toEqual([{ preserved: 'legacy' }]);
      expect(await tx.$queryRawUnsafe('SELECT COUNT(*)::int AS count FROM "YandexDeliveryAttempt"')).toEqual([{ count: 0 }]);
      throw rollback;
    }); } catch (error) { if (error !== rollback) throw error; }

    const candidates = await db.$queryRaw<Array<{ id: string; version: number; supplierOrganizationId: string; warehouseId: string }>>`
      SELECT o.id,o.version,o."supplierOrganizationId",w.id AS "warehouseId" FROM "SupplierOrder" o
      JOIN "Warehouse" w ON w."supplierOrganizationId"=o."supplierOrganizationId" AND w.status='ACTIVE'
      WHERE NOT EXISTS(SELECT 1 FROM "YandexDeliveryAttempt" a WHERE a."orderId"=o.id AND a."warehouseId"=w.id) LIMIT 1`;
    const order = candidates[0]; expect(order).toBeTruthy();
    const actor = { actorId: randomUUID(), organizationId: order.supplierOrganizationId };
    const input = { orderId: order.id, warehouseId: order.warehouseId, expectedOrderVersion: order.version,
      conditionsHash: 'a'.repeat(64), request: { synthetic: true } };
    await expect(store.prepare(input, { ...actor, organizationId: randomUUID() })).rejects.toThrow('not found');
    await expect(store.prepare({ ...input, warehouseId: randomUUID() }, actor)).rejects.toThrow('not found');
    await expect(store.prepare({ ...input, expectedOrderVersion: order.version + 1 }, actor)).rejects.toThrow('changed');
    const pair = await Promise.all([store.prepare(input, actor), store.prepare(input, actor)]);
    const row = pair[0]; ids.push(row.id);
    expect(pair[1].id).toBe(row.id); expect(pair[1].requestId).toBe(row.requestId);
    await expect(store.prepare({ ...input, request: { changed: true } }, actor)).rejects.toThrow('другими');
    expect(await store.get(row.id, randomUUID())).toBeNull();
    expect(await db.auditLog.count({ where: { entityId: row.id, action: 'yandex.claim.prepared' } })).toBe(1);
    expect((await store.recoverable(new Date(Date.now() + 600000), 25)).some(value => value.id === row.id)).toBe(false);

    const observed: ClaimObservation = { id: 'a'.repeat(32), status: 'ready_for_approval', version: 1, offer: null };
    const provider = { create: vi.fn().mockRejectedValueOnce(new Error('lost response')).mockResolvedValue(observed),
      info: vi.fn().mockResolvedValue(observed), accept: vi.fn(), cancellation: vi.fn().mockResolvedValue('free'),
      cancel: vi.fn().mockResolvedValue({ ...observed, status: 'cancelled' }) };
    const lifecycle = new YandexClaimLifecycle(store, provider, async () => null);
    await Promise.all([lifecycle.synchronize(row.id, actor), lifecycle.synchronize(row.id, actor)]);
    expect(provider.create).toHaveBeenCalledTimes(1);
    expect((await store.get(row.id, actor.organizationId))?.state).toBe('UNKNOWN');
    expect((await store.recoverable(new Date(), 25)).some(value => value.id === row.id)).toBe(false);
    expect(await store.recoverable(new Date(Date.now() + 600000), 25)).toContainEqual({ id: row.id, organizationId: actor.organizationId });
    const recovered = await lifecycle.synchronize(row.id, actor);
    expect(recovered.state).toBe('SYNCED'); expect(provider.create.mock.calls[0]).toEqual(provider.create.mock.calls[1]);
    await expect(lifecycle.accept(row.id, actor)).rejects.toThrow(); expect(provider.accept).not.toHaveBeenCalled();

    let release!: (value: ClaimObservation) => void;
    provider.info.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const stale = lifecycle.synchronize(row.id, actor);
    await vi.waitFor(() => expect(provider.info).toHaveBeenCalledTimes(1));
    // Simulate a process dying with its durable operation lease still held.
    await db.$executeRaw`UPDATE "YandexDeliveryAttempt" SET "leaseUntil"=${new Date(0).toISOString()}::timestamp WHERE id=${row.id}::uuid`;
    provider.info.mockResolvedValue({ ...observed, status: 'cancelled' });
    await lifecycle.synchronize(row.id, actor);
    release(observed); expect((await stale).observation?.status).toBe('cancelled');
    expect((await store.recoverable(new Date(Date.now() + 600000), 25)).some(value => value.id === row.id)).toBe(false);
    const broken = new Proxy(db, { get(target, key) {
      if (key === '$transaction') return (callback: (tx: Prisma.TransactionClient) => Promise<unknown>) => db.$transaction(tx => callback(new Proxy(tx, {
        get(client, property) {
          if (property === 'auditLog') return { create: async () => { throw new Error('audit unavailable'); } };
          const value = Reflect.get(client, property); return typeof value === 'function' ? value.bind(client) : value;
        },
      })));
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    const failing = new PostgresYandexClaimStore(broken as unknown as PrismaService);
    const before = (await store.get(row.id, actor.organizationId))!;
    await expect(failing.claim(before, 'INFO', actor, new Date())).rejects.toThrow('audit unavailable');
    expect(await store.get(row.id, actor.organizationId)).toEqual(before);
    const pending = (await store.claim(before, 'INFO', actor, new Date()))!;
    await expect(failing.finish(pending, observed, actor)).rejects.toThrow('audit unavailable');
    expect(await store.get(row.id, actor.organizationId)).toEqual(pending);
    await db.$executeRaw`DELETE FROM "YandexDeliveryAttempt" WHERE id=${row.id}::uuid`;
    await expect(failing.prepare(input, actor)).rejects.toThrow('audit unavailable');
    expect(await db.$queryRaw`SELECT id FROM "YandexDeliveryAttempt" WHERE "orderId"=${order.id}::uuid AND "warehouseId"=${order.warehouseId}::uuid`).toEqual([]);
  } finally {
    for (const id of ids) {
      await db.auditLog.deleteMany({ where: { entityId: id, action: { startsWith: 'yandex.claim.' } } });
      await db.$executeRaw`DELETE FROM "YandexDeliveryAttempt" WHERE id=${id}::uuid`;
    }
    await db.$disconnect();
  }
}, 30000);
