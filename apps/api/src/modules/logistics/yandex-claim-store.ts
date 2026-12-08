import { ConflictException, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { PrismaService } from '../../platform/prisma/prisma.service';
import { finishedClaimStatuses, type ClaimActor, type ClaimObservation, type ClaimOperation, type ClaimRow, type YandexClaimStore } from './yandex-claim-state';

export class PostgresYandexClaimStore implements YandexClaimStore {
  constructor(private readonly prisma: PrismaService) {}

  async recoverable(now: Date, limit: number): Promise<Array<{ id: string; organizationId: string }>> {
    const bounded = Math.max(1, Math.min(25, Number.isSafeInteger(limit) ? limit : 25));
    const terminal = [...finishedClaimStatuses];
    return this.prisma.$queryRaw`SELECT a.id,a."organizationId" FROM "YandexDeliveryAttempt" a
      JOIN "SupplierOrder" o ON o.id=a."orderId" AND o."supplierOrganizationId"=a."organizationId"
      WHERE a.state IN ('UNKNOWN','PENDING','SYNCED')
      AND (a."leaseUntil" IS NULL OR a."leaseUntil"<=${now.toISOString()}::timestamp)
      AND (a.observation IS NULL OR NOT (a.observation->>'status'=ANY(${terminal}::text[])))
      AND a."updatedAt"<=${now.toISOString()}::timestamp-
        CASE WHEN a.state='UNKNOWN' THEN INTERVAL '5 minutes' ELSE INTERVAL '30 seconds' END
      ORDER BY a."updatedAt",a.id LIMIT ${bounded}`;
  }

  async prepare(input: { orderId: string; warehouseId: string; expectedOrderVersion: number;
    conditionsHash: string; request: Record<string, unknown> }, actor: ClaimActor): Promise<ClaimRow> {
    if (!actor.actorId || !actor.organizationId) throw new NotFoundException('Delivery not found');
    if (!/^[a-f0-9]{64}$/.test(input.conditionsHash)) throw new ConflictException('Invalid delivery conditions fingerprint');
    const encoded = JSON.stringify(input.request);
    if (Buffer.byteLength(encoded) > 128 * 1024) throw new ConflictException('Delivery request too large');
    const requestHash = createHash('sha256').update(encoded).digest('hex');
    return this.prisma.$transaction(async tx => {
      const orders = await tx.$queryRaw<Array<{ version: number }>>`SELECT "version" FROM "SupplierOrder"
        WHERE id=${input.orderId}::uuid AND "supplierOrganizationId"=${actor.organizationId}::uuid FOR SHARE`;
      const order = orders[0];
      if (!order) throw new NotFoundException('Order not found');
      const warehouse = await tx.warehouse.findFirst({ where: { id: input.warehouseId, supplierOrganizationId: actor.organizationId, status: 'ACTIVE' }, select: { id: true } });
      if (!warehouse) throw new NotFoundException('Warehouse not found');
      const existing = await tx.$queryRaw<ClaimRow[]>`SELECT * FROM "YandexDeliveryAttempt" WHERE "orderId"=${input.orderId}::uuid AND "warehouseId"=${input.warehouseId}::uuid AND "organizationId"=${actor.organizationId}::uuid`;
      if (existing[0]) return this.replay(existing[0], requestHash, input.conditionsHash);
      if (order.version !== input.expectedOrderVersion) throw new ConflictException('Order changed');
      const rows = await tx.$queryRaw<ClaimRow[]>`INSERT INTO "YandexDeliveryAttempt"
        ("id","orderId","warehouseId","organizationId","requestId","requestHash","conditionsHash","request")
        VALUES (${randomUUID()}::uuid,${input.orderId}::uuid,${input.warehouseId}::uuid,${actor.organizationId}::uuid,
          ${randomUUID()}::uuid,${requestHash},${input.conditionsHash},${encoded}::jsonb)
        ON CONFLICT ("orderId","warehouseId") DO NOTHING RETURNING *`;
      if (rows[0]) {
        await tx.auditLog.create({ data: { ...actor, action: 'yandex.claim.prepared', entityType: 'YandexDeliveryAttempt', entityId: rows[0].id, after: { state: 'PREPARED' } } });
        return rows[0];
      }
      const replay = await tx.$queryRaw<ClaimRow[]>`SELECT * FROM "YandexDeliveryAttempt" WHERE "orderId"=${input.orderId}::uuid AND "warehouseId"=${input.warehouseId}::uuid AND "organizationId"=${actor.organizationId}::uuid`;
      if (!replay[0]) throw new ConflictException('Delivery changed');
      return this.replay(replay[0], requestHash, input.conditionsHash);
    });
  }

  private replay(row: ClaimRow, requestHash: string, conditionsHash: string) {
    if (row.requestHash !== requestHash || row.conditionsHash !== conditionsHash) {
      throw new ConflictException('Заявка уже подготовлена с другими условиями. Сначала уточните её статус.');
    }
    return row;
  }

  async get(id: string, organizationId: string): Promise<ClaimRow | null> {
    const rows = await this.prisma.$queryRaw<ClaimRow[]>`SELECT a.* FROM "YandexDeliveryAttempt" a
      JOIN "SupplierOrder" o ON o.id=a."orderId"
      WHERE a.id=${id}::uuid AND a."organizationId"=${organizationId}::uuid AND o."supplierOrganizationId"=${organizationId}::uuid`;
    return rows[0] ?? null;
  }

  async claim(row: ClaimRow, operation: ClaimOperation, actor: ClaimActor, now: Date): Promise<ClaimRow | null> {
    if (!actor.actorId || row.organizationId !== actor.organizationId) throw new NotFoundException('Delivery not found');
    return this.prisma.$transaction(async tx => {
      const rows = await tx.$queryRaw<ClaimRow[]>`UPDATE "YandexDeliveryAttempt" SET "state"='PENDING',
        "operation"=${operation},"version"="version"+1,"leaseUntil"=${new Date(now.getTime() + 60000).toISOString()}::timestamp,
        "updatedAt"=${now.toISOString()}::timestamp
        WHERE id=${row.id}::uuid AND "organizationId"=${actor.organizationId}::uuid AND "version"=${row.version}
        AND ("leaseUntil" IS NULL OR "leaseUntil"<=${now.toISOString()}::timestamp) RETURNING *`;
      if (rows[0]) await tx.auditLog.create({ data: { ...actor, action: 'yandex.claim.operation_requested', entityType: 'YandexDeliveryAttempt', entityId: row.id, after: { operation, version: rows[0].version } } });
      return rows[0] ?? null;
    });
  }

  async finish(row: ClaimRow, observation: ClaimObservation | null, actor: ClaimActor): Promise<ClaimRow | null> {
    if (!actor.actorId || row.organizationId !== actor.organizationId) throw new NotFoundException('Delivery not found');
    return this.prisma.$transaction(async tx => {
      const state = observation ? 'SYNCED' : 'UNKNOWN';
      const rows = await tx.$queryRaw<ClaimRow[]>`UPDATE "YandexDeliveryAttempt" SET "state"=${state},
        "observation"=COALESCE(${observation ? JSON.stringify(observation) : null}::jsonb,"observation"),
        "leaseUntil"=NULL,"version"="version"+1,"updatedAt"=${new Date().toISOString()}::timestamp
        WHERE id=${row.id}::uuid AND "organizationId"=${actor.organizationId}::uuid AND "version"=${row.version} RETURNING *`;
      if (rows[0]) await tx.auditLog.create({ data: { ...actor, action: 'yandex.claim.operation_observed', entityType: 'YandexDeliveryAttempt', entityId: row.id,
        after: { state, status: observation?.status ?? null, operation: row.operation } } });
      return rows[0] ?? null;
    });
  }
}
