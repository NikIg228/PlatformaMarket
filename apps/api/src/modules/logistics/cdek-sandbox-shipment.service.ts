import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { cdekSandboxShipmentSchema, type CdekSandboxBookingInput, type CdekSandboxShipment } from "@marketplace/schemas";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { CdekSandboxAdapter } from "./cdek-sandbox.adapter";

type Actor = { organizationId: string; actorId: string };
type Row = Omit<CdekSandboxShipment, "mode" | "updatedAt"> & { orderId: string; organizationId: string; requestHash: string; version: number; updatedAt: Date };
type ProviderResult = Awaited<ReturnType<CdekSandboxAdapter["shipment"]>>;

@Injectable()
export class CdekSandboxShipmentService {
  constructor(private readonly prisma: PrismaService, private readonly cdek: CdekSandboxAdapter) {}

  private async access(orderId: string, actor: Actor, write = false) {
    if (!actor.organizationId || !actor.actorId) throw new NotFoundException("Order not found");
    const order = await this.prisma.supplierOrder.findFirst({ where: { id: orderId,
      ...(write ? { supplierOrganizationId: actor.organizationId } : { OR: [{ supplierOrganizationId: actor.organizationId }, { buyerOrganizationId: actor.organizationId }] }),
    }, select: { id: true, supplierOrganizationId: true } });
    if (!order) throw new NotFoundException("Order not found");
    if (!this.cdek.enabled()) throw new ServiceUnavailableException("Учебное подключение СДЭК отключено.");
    return order.supplierOrganizationId;
  }

  private async row(orderId: string, organizationId: string) {
    const rows = await this.prisma.$queryRaw<Row[]>`SELECT * FROM "CdekSandboxShipment" WHERE "orderId"=${orderId}::uuid AND "organizationId"=${organizationId}::uuid`;
    return rows[0] ?? null;
  }
  private result(row: Row | null) { return row ? cdekSandboxShipmentSchema.parse({ ...row, mode: "sandbox", updatedAt: row.updatedAt.toISOString() }) : null; }
  private replay(row: Row, hash: string) {
    if (row.requestHash !== hash) throw new ConflictException("В этом заказе уже есть тестовое отправление с другими параметрами. Обновите его статус.");
    return this.result(row)!;
  }

  async get(orderId: string, actor: Actor) {
    const supplierId = await this.access(orderId, actor);
    return this.result(await this.row(orderId, supplierId));
  }

  async create(orderId: string, input: CdekSandboxBookingInput, actor: Actor) {
    await this.access(orderId, actor, true);
    const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const existing = await this.row(orderId, actor.organizationId);
    if (existing) return this.replay(existing, hash);
    const [quote, fromPoints, toPoints] = await Promise.all([this.cdek.quote(input), this.cdek.points(input.fromCityCode, "send"), this.cdek.points(input.toCityCode, "receive")]);
    const tariff = quote.tariffs.find(row => row.code === input.tariffCode && row.deliveryMode === 4);
    const from = fromPoints.find(row => row.code === input.shipmentPoint), to = toPoints.find(row => row.code === input.deliveryPoint);
    if (!tariff || !from || !to) throw new ConflictException("Проверьте тариф ПВЗ–ПВЗ и выбранные пункты в указанных городах.");
    if (tariff.amountMinor !== input.expectedAmountMinor) throw new ConflictException("Учебный тариф изменился. Пересчитайте доставку и выберите тариф заново.");
    const id = randomUUID(), number = `mkt-${id}`;
    const selection = { input, from, to, tariffName: tariff.name };
    const claimed = await this.prisma.$transaction(async tx => {
      // Explicit timestamp cast preserves UTC when the PostgreSQL session uses a local timezone.
      const now = new Date().toISOString();
      const rows = await tx.$queryRaw<Row[]>`INSERT INTO "CdekSandboxShipment" ("id","orderId","organizationId","actorId","number","requestHash","selection","state","createdAt","updatedAt")
        VALUES (${id}::uuid,${orderId}::uuid,${actor.organizationId}::uuid,${actor.actorId}::uuid,${number},${hash},${JSON.stringify(selection)}::jsonb,'CREATING',${now}::timestamp,${now}::timestamp)
        ON CONFLICT ("orderId") DO NOTHING RETURNING *`;
      if (rows[0]) await tx.auditLog.create({ data: { ...actor, action: "cdek.sandbox.create_requested", entityType: "CdekSandboxShipment", entityId: id, after: { state: "CREATING" } } });
      return rows[0];
    });
    if (!claimed) return this.replay((await this.row(orderId, actor.organizationId))!, hash);
    let provider: ProviderResult;
    try { provider = await this.cdek.createShipment(number, input); }
    catch { return this.update(claimed, "UNKNOWN", null, actor); }
    return this.update(claimed, !provider.rejected && provider.providerId && provider.trackingNumber ? "SUBMITTED" : "UNKNOWN", provider, actor);
  }

  async refresh(orderId: string, actor: Actor) {
    const supplierId = await this.access(orderId, actor);
    const row = await this.row(orderId, supplierId);
    if (!row) throw new NotFoundException("Test shipment not found");
    if (row.state === "CANCELLED") return this.result(row)!;
    if (row.state === "CREATING" && Date.now() - row.updatedAt.getTime() < 60000) return this.result(row)!;
    const cancelling = row.state === "CANCEL_PENDING" || row.state === "CANCEL_UNKNOWN";
    const provider = await this.cdek.shipment(row.number, row.providerId, row.trackingNumber, cancelling);
    if (provider.number && provider.number !== row.number) throw new ConflictException("СДЭК вернул другой номер отправления.");
    if (row.trackingNumber && ((provider.providerId && row.providerId !== provider.providerId) || (provider.trackingNumber && row.trackingNumber !== provider.trackingNumber))) throw new ConflictException("СДЭК вернул другой идентификатор подтверждённого отправления.");
    if (!row.trackingNumber && provider.trackingNumber && provider.number !== row.number) throw new ConflictException("Не удалось подтвердить номер найденной накладной.");
    const confirmed = !provider.rejected && provider.providerId && provider.trackingNumber;
    const state = provider.cancelled ? "CANCELLED" : cancelling ? row.state : confirmed ? "SUBMITTED" : "UNKNOWN";
    return this.update(row, state, provider, actor);
  }

  async cancel(orderId: string, actor: Actor) {
    await this.access(orderId, actor, true);
    const row = await this.row(orderId, actor.organizationId);
    if (!row) throw new NotFoundException("Test shipment not found");
    if (["CANCELLED", "CANCEL_PENDING", "CANCEL_UNKNOWN"].includes(row.state)) return this.result(row)!;
    if (!row.providerId || !row.trackingNumber || row.state !== "SUBMITTED") throw new ConflictException("Сначала получите подтверждённый идентификатор тестового отправления.");
    const claimed = await this.store(row, "CANCEL_PENDING", null, actor);
    if (!claimed) return this.result(await this.row(orderId, actor.organizationId))!;
    let provider: ProviderResult;
    try { provider = await this.cdek.cancelShipment(row.providerId); }
    catch { return this.update(claimed, "CANCEL_UNKNOWN", null, actor); }
    if ((provider.providerId && provider.providerId !== row.providerId)
      || (provider.trackingNumber && provider.trackingNumber !== row.trackingNumber)
      || (provider.number && provider.number !== row.number)) {
      return this.update(claimed, "CANCEL_UNKNOWN", null, actor);
    }
    return this.update(claimed, provider.cancelled ? "CANCELLED" : "CANCEL_PENDING", provider, actor);
  }

  private async update(row: Row, state: Row["state"], provider: ProviderResult | null, actor: Actor) {
    return this.result(await this.store(row, state, provider, actor) ?? await this.row(row.orderId, row.organizationId))!;
  }

  private async store(row: Row, state: Row["state"], provider: ProviderResult | null, actor: Actor) {
    return this.prisma.$transaction(async tx => {
      const rows = await tx.$queryRaw<Row[]>`UPDATE "CdekSandboxShipment" SET "state"=${state},
        "providerId"=${provider?.providerId ?? row.providerId}::uuid,"trackingNumber"=${provider?.trackingNumber ?? row.trackingNumber},
        "providerStatus"=${provider?.status ?? row.providerStatus},"version"="version"+1,"updatedAt"=${new Date().toISOString()}::timestamp
        WHERE "id"=${row.id}::uuid AND "organizationId"=${row.organizationId}::uuid AND "version"=${row.version} RETURNING *`;
      if (rows[0]) await tx.auditLog.create({ data: { ...actor, action: "cdek.sandbox.state_changed", entityType: "CdekSandboxShipment", entityId: row.id, before: { state: row.state, providerId: row.providerId }, after: { state, providerId: rows[0].providerId } } });
      return rows[0] ?? null;
    });
  }
}
