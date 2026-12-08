import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { CreateInventoryLotInput, CreateInventoryReservationInput, CreateLotRecallInput, ResolveLotRecallInput, SetInventoryBalanceInput } from "@marketplace/schemas";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { SupplierAccessService, type SupplierActorContext } from "../suppliers/supplier-access.service";
import { DataFreshnessService } from "./data-freshness.service";
import { lockInventoryBalances, lotIsUsable, usableLotWhere } from "./lot-eligibility";

function availability(quantity: number) {
  if (quantity <= 0) return "OUT_OF_STOCK" as const;
  if (quantity <= 5) return "LOW_STOCK" as const;
  return "IN_STOCK" as const;
}

@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService, private readonly access: SupplierAccessService, private readonly freshness: DataFreshnessService) {}

  async balances(supplierOrganizationId: string, context: SupplierActorContext) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    return this.prisma.inventoryBalance.findMany({ where: { supplierOrganizationId }, include: { warehouse: true, productVariant: { include: { product: true } }, offer: { include: { publication: true } }, lots: { orderBy: { expirationDate: { sort: "asc", nulls: "last" } } }, reservations: { where: { status: "ACTIVE" } } }, orderBy: { updatedAt: "desc" } });
  }

  async setBalance(supplierOrganizationId: string, input: SetInventoryBalanceInput, context: SupplierActorContext,
    transaction?: Prisma.TransactionClient, expectedVersion?: number | null) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    await this.access.requireProfile(supplierOrganizationId);
    const db = transaction ?? this.prisma;
    const [warehouse, variant, offer] = await Promise.all([
      db.warehouse.findFirst({ where: { id: input.warehouseId, supplierOrganizationId } }),
      db.productVariant.findUnique({ where: { id: input.productVariantId } }),
      input.offerId ? db.supplierOffer.findFirst({ where: { id: input.offerId, supplierOrganizationId, productVariantId: input.productVariantId } }) : Promise.resolve(null),
    ]);
    if (!warehouse) throw new NotFoundException("Warehouse not found");
    if (!variant) throw new NotFoundException("Product variant not found");
    if (input.offerId && !offer) throw new NotFoundException("Supplier offer not found for this variant");
    const now = new Date();
    const freshnessPolicy = await this.freshness.resolvePolicy(supplierOrganizationId, input.source, "INVENTORY");
    const freshnessExpiresAt = new Date(now.getTime() + freshnessPolicy.staleAfterMinutes * 60_000);
    const write = async (tx: Prisma.TransactionClient) => {
      const before = await tx.inventoryBalance.findUnique({ where: { supplierOrganizationId_warehouseId_productVariantId: { supplierOrganizationId, warehouseId: input.warehouseId, productVariantId: input.productVariantId } } });
      if (expectedVersion !== undefined && (before?.version ?? null) !== expectedVersion)
        throw new ConflictException("Остаток изменился после открытия формы. Сравните текущие данные с введёнными.");
      if (input.initialForOffer && before && before.offerId !== input.offerId) throw new ConflictException("Для этого варианта на складе уже существует остаток. Проверьте его в разделе остатков; создание предложения не должно перезаписывать другой учёт.");
      const effectiveReserved = before ? Number(before.quantityReserved) : input.quantityReserved;
      const safetyStock = input.initialForOffer && before ? Number(before.safetyStock) : input.safetyStock;
      if (effectiveReserved + safetyStock > input.quantityOnHand) throw new ConflictException("On-hand update cannot invalidate existing reservations and safety stock");
      const quantityAvailable = input.quantityOnHand - effectiveReserved - safetyStock;
      let balance;
      if (before) {
        const updated = await tx.inventoryBalance.updateMany({ where: { id: before.id, version: before.version }, data: { offerId: input.offerId ?? null, quantityOnHand: input.quantityOnHand, safetyStock, quantityAvailable, availabilityStatus: availability(quantityAvailable), freshnessStatus: "FRESH", freshnessExpiresAt, source: input.source, externalUpdatedAt: now, lastSuccessfulSyncAt: now, version: { increment: 1 } } });
        if (updated.count !== 1) throw new ConflictException("Inventory balance changed concurrently; retry the update");
        balance = await tx.inventoryBalance.findUniqueOrThrow({ where: { id: before.id } });
      } else {
        balance = await tx.inventoryBalance.create({ data: { supplierOrganizationId, warehouseId: input.warehouseId, productVariantId: input.productVariantId, offerId: input.offerId ?? null, quantityOnHand: input.quantityOnHand, quantityReserved: effectiveReserved, safetyStock: input.safetyStock, quantityAvailable, availabilityStatus: availability(quantityAvailable), freshnessStatus: "FRESH", freshnessExpiresAt, source: input.source, externalUpdatedAt: now, lastSuccessfulSyncAt: now } });
      }
      await tx.auditLog.create({ data: { ...context, action: "inventory.balance.set", entityType: "InventoryBalance", entityId: balance.id, before: before ?? Prisma.JsonNull, after: balance } });
      await tx.outboxEvent.create({ data: { aggregateType: "InventoryBalance", aggregateId: balance.id, eventType: "InventoryBalanceChanged", payload: { supplierOrganizationId, balanceId: balance.id, quantityAvailable } } });
      return balance;
    };
    return transaction ? write(transaction) : this.prisma.$transaction(write, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async createLot(supplierOrganizationId: string, input: CreateInventoryLotInput, context: SupplierActorContext) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "InventoryBalance"
        WHERE id = ${input.inventoryBalanceId}::uuid AND "supplierOrganizationId" = ${supplierOrganizationId}::uuid
        FOR UPDATE
      `;
      if (!locked.length) throw new NotFoundException("Inventory balance not found");
      const balance = await tx.inventoryBalance.findFirstOrThrow({ where: { id: input.inventoryBalanceId, supplierOrganizationId } });
      if (input.offerId) {
        const offer = await tx.supplierOffer.findFirst({ where: { id: input.offerId, supplierOrganizationId, productVariantId: balance.productVariantId } });
        if (!offer) throw new NotFoundException("Supplier offer not found for this inventory balance");
      }
      // Read after the balance lock so a waiting creator sees the preceding committed lot.
      const allocatedLots = await tx.inventoryLot.aggregate({ where: { inventoryBalanceId: balance.id, status: { notIn: ["DEPLETED", "EXPIRED", "RECALLED"] } }, _sum: { quantityOnHand: true } });
      if (new Prisma.Decimal(allocatedLots._sum.quantityOnHand ?? 0).plus(input.quantityOnHand).gt(balance.quantityOnHand)) throw new BadRequestException("Total lot quantity cannot exceed warehouse balance");
      const quantityAvailable = new Prisma.Decimal(input.quantityOnHand).minus(input.quantityReserved);
      const lot = await tx.inventoryLot.create({ data: {
        inventoryBalanceId: balance.id,
        supplierOrganizationId,
        warehouseId: balance.warehouseId,
        productVariantId: balance.productVariantId,
        offerId: input.offerId ?? balance.offerId,
        lotNumber: input.lotNumber,
        series: input.series ?? null,
        serialNumber: input.serialNumber ?? null,
        manufactureDate: input.manufactureDate ? new Date(input.manufactureDate) : null,
        expirationDate: input.expirationDate ? new Date(input.expirationDate) : null,
        registrationCertificate: input.registrationCertificate ?? null,
        importerOrganizationId: input.importerOrganizationId ?? null,
        originSource: input.originSource ?? null,
        quantityOnHand: input.quantityOnHand,
        quantityReserved: input.quantityReserved,
        quantityAvailable,
        status: input.status,
      } });
      await tx.auditLog.create({ data: { ...context, action: "inventory.lot.created", entityType: "InventoryLot", entityId: lot.id, after: lot } });
      await tx.outboxEvent.create({ data: { aggregateType: "InventoryLot", aggregateId: lot.id, eventType: "InventoryLotCreated", payload: { supplierOrganizationId, lotId: lot.id, balanceId: balance.id } } });
      return lot;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  async reserveForOrder(supplierOrganizationId: string, balanceId: string, input: CreateInventoryReservationInput, supplierOrderItemId: string, context: SupplierActorContext) {
    return this.reserve(supplierOrganizationId, balanceId, input, context, supplierOrderItemId);
  }

  async reserve(supplierOrganizationId: string, balanceId: string, input: CreateInventoryReservationInput, context: SupplierActorContext, supplierOrderItemId?: string) {
    if (supplierOrderItemId) {
      const orderItem = await this.prisma.supplierOrderItem.findFirst({ where: { id: supplierOrderItemId, supplierOrder: { supplierOrganizationId } } });
      if (!orderItem) throw new NotFoundException("Supplier order item not found");
    } else {
      await this.access.assertCanManage(supplierOrganizationId, context);
    }
    const existing = await this.prisma.inventoryReservation.findUnique({ where: { supplierOrganizationId_idempotencyKey: { supplierOrganizationId, idempotencyKey: input.idempotencyKey } } });
    if (existing) {
      if (Number(existing.quantity) !== input.quantity || existing.inventoryBalanceId !== balanceId) throw new ConflictException("Idempotency key was already used with another reservation request");
      if (supplierOrderItemId && existing.supplierOrderItemId && existing.supplierOrderItemId !== supplierOrderItemId) throw new ConflictException("Reservation already belongs to another order item");
      if (supplierOrderItemId && !existing.supplierOrderItemId) return this.prisma.inventoryReservation.update({ where: { id: existing.id }, data: { supplierOrderItemId } });
      return existing;
    }
    const balance = await this.prisma.inventoryBalance.findFirst({ where: { id: balanceId, supplierOrganizationId } });
    if (!balance) throw new NotFoundException("Inventory balance not found");
    let lot = input.inventoryLotId ? await this.prisma.inventoryLot.findFirst({ where: { id: input.inventoryLotId, inventoryBalanceId: balanceId, supplierOrganizationId, status: "ACTIVE", OR: [{ expirationDate: null }, { expirationDate: { gt: new Date() } }] } }) : null;
    if (input.inventoryLotId && !lot) throw new NotFoundException("Active inventory lot not found");
    if (!lot) {
      lot = await this.prisma.inventoryLot.findFirst({
        where: { inventoryBalanceId: balanceId, supplierOrganizationId, status: "ACTIVE", quantityAvailable: { gte: input.quantity }, OR: [{ expirationDate: null }, { expirationDate: { gt: new Date() } }] },
        orderBy: { expirationDate: { sort: "asc", nulls: "last" } },
      });
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const balanceUpdate = await tx.inventoryBalance.updateMany({
          where: { id: balanceId, supplierOrganizationId, quantityAvailable: { gte: input.quantity } },
          data: { quantityAvailable: { decrement: input.quantity }, quantityReserved: { increment: input.quantity }, version: { increment: 1 } },
        });
        if (balanceUpdate.count === 0) throw new ConflictException("Insufficient available inventory");
        if (!lot && await tx.inventoryLot.count({ where: { inventoryBalanceId: balanceId } }) > 0)
          throw new ConflictException("У остатка есть партии, но ни одна пригодная партия не покрывает количество");
        const reservedBalance = await tx.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } });
        await tx.inventoryBalance.update({ where: { id: balanceId }, data: { availabilityStatus: availability(Number(reservedBalance.quantityAvailable)) } });
        if (lot) {
          const lotUpdate = await tx.inventoryLot.updateMany({ where: { id: lot.id, ...usableLotWhere(), quantityAvailable: { gte: input.quantity } }, data: { quantityAvailable: { decrement: input.quantity }, quantityReserved: { increment: input.quantity }, version: { increment: 1 } } });
          if (lotUpdate.count === 0) throw new ConflictException("Selected lot no longer has sufficient inventory");
        }
        const reservation = await tx.inventoryReservation.create({ data: {
          inventoryBalanceId: balanceId,
          inventoryLotId: lot?.id ?? null,
          supplierOrganizationId,
          warehouseId: balance.warehouseId,
          productVariantId: balance.productVariantId,
          quantity: input.quantity,
          expiresAt: new Date(Date.now() + input.ttlMinutes * 60_000),
          idempotencyKey: input.idempotencyKey,
          referenceType: input.referenceType ?? null,
          referenceId: input.referenceId ?? null,
          supplierOrderItemId: supplierOrderItemId ?? null,
        } });
        await tx.auditLog.create({ data: { ...context, action: "inventory.reserved", entityType: "InventoryReservation", entityId: reservation.id, after: reservation } });
        await tx.outboxEvent.create({ data: { aggregateType: "InventoryReservation", aggregateId: reservation.id, eventType: "InventoryReserved", payload: { supplierOrganizationId, reservationId: reservation.id, balanceId, lotId: lot?.id ?? null, quantity: input.quantity } } });
        return reservation;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const raced = await this.prisma.inventoryReservation.findUnique({ where: { supplierOrganizationId_idempotencyKey: { supplierOrganizationId, idempotencyKey: input.idempotencyKey } } });
        if (raced) {
          if (Number(raced.quantity) !== input.quantity || raced.inventoryBalanceId !== balanceId) throw new ConflictException("Idempotency key was already used with another reservation request");
          if (supplierOrderItemId && raced.supplierOrderItemId && raced.supplierOrderItemId !== supplierOrderItemId) throw new ConflictException("Reservation already belongs to another order item");
          if (supplierOrderItemId && !raced.supplierOrderItemId) return this.prisma.inventoryReservation.update({ where: { id: raced.id }, data: { supplierOrderItemId } });
          return raced;
        }
      }
      throw error;
    }
  }

  async releaseReservation(reservationId: string, context: SupplierActorContext, quantity?: number) {
    return this.prisma.$transaction(
      (tx) =>
        this.releaseReservationInTransaction(
          tx,
          reservationId,
          context,
          quantity,
        ),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async releaseReservationInTransaction(
    tx: Prisma.TransactionClient,
    reservationId: string,
    context: { actorId: string | null; organizationId: string },
    quantity?: number,
  ) {
    const identity = await tx.inventoryReservation.findUnique({ where: { id: reservationId }, select: { inventoryBalanceId: true } });
    if (!identity) throw new NotFoundException("Inventory reservation not found");
    await lockInventoryBalances(tx, [identity.inventoryBalanceId]);
    const current = await tx.inventoryReservation.findUnique({
      where: { id: reservationId },
      include: { inventoryLot: true },
    });
    if (!current)
      throw new NotFoundException("Inventory reservation not found");
    if (current.status !== "ACTIVE") return current;
    const currentQuantity = current.quantity;
    const releaseQuantity = quantity === undefined ? currentQuantity : new Prisma.Decimal(quantity);
    if (!releaseQuantity.isFinite() || releaseQuantity.lte(0) || releaseQuantity.gt(currentQuantity))
      throw new BadRequestException(
        "Release quantity must be positive and cannot exceed the active reservation",
      );
    const shouldRestoreAvailability =
      !current.inventoryLot || lotIsUsable(current.inventoryLot);
    const balance = await tx.inventoryBalance.findUniqueOrThrow({
      where: { id: current.inventoryBalanceId },
    });
    const nextAvailable = balance.quantityAvailable.plus(shouldRestoreAvailability ? releaseQuantity : 0);
    await tx.inventoryBalance.update({
      where: { id: balance.id },
      data: {
        quantityReserved: { decrement: releaseQuantity },
        quantityAvailable: nextAvailable,
        availabilityStatus: availability(nextAvailable.toNumber()),
        version: { increment: 1 },
      },
    });
    if (current.inventoryLotId) {
      await tx.inventoryLot.update({
        where: { id: current.inventoryLotId },
        data: {
          quantityReserved: { decrement: releaseQuantity },
          ...(shouldRestoreAvailability
            ? { quantityAvailable: { increment: releaseQuantity } }
            : {}),
          version: { increment: 1 },
        },
      });
    }
    const remaining = currentQuantity.minus(releaseQuantity);
    const released = await tx.inventoryReservation.update({
      where: { id: reservationId },
      data:
        remaining.isZero() ? { status: "RELEASED" } : { quantity: remaining },
    });
    await tx.auditLog.create({
      data: {
        ...context,
        action:
          remaining.isZero()
            ? "inventory.reservation.released"
            : "inventory.reservation.reduced",
        entityType: "InventoryReservation",
        entityId: reservationId,
        before: current,
        after: released,
      },
    });
    await tx.outboxEvent.create({
      data: {
        aggregateType: "InventoryReservation",
        aggregateId: reservationId,
        eventType:
          remaining.isZero()
            ? "InventoryReservationReleased"
            : "InventoryReservationReduced",
        payload: {
          supplierOrganizationId: current.supplierOrganizationId,
          reservationId,
          releasedQuantity: releaseQuantity.toNumber(),
          remainingQuantity: remaining.toNumber(),
        },
      },
    });
    return released;
  }

  async recalls(supplierOrganizationId: string, context: SupplierActorContext) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    return this.prisma.lotRecall.findMany({ where: { supplierOrganizationId }, include: { inventoryLot: { include: { productVariant: { include: { product: true } }, warehouse: true } } }, orderBy: [{ status: "asc" }, { startedAt: "desc" }] });
  }

  async recallLot(supplierOrganizationId: string, input: CreateLotRecallInput, context: SupplierActorContext) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    const identity = await this.prisma.inventoryLot.findFirst({ where: { id: input.inventoryLotId, supplierOrganizationId }, select: { inventoryBalanceId: true } });
    if (!identity) throw new NotFoundException("Inventory lot not found");
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockInventoryBalances(tx, [identity.inventoryBalanceId]);
        await tx.$queryRaw`SELECT id FROM "InventoryLot" WHERE id = ${input.inventoryLotId}::uuid FOR UPDATE`;
        const lot = await tx.inventoryLot.findFirst({ where: { id: input.inventoryLotId, supplierOrganizationId }, include: { inventoryBalance: true, reservations: { where: { status: { in: ["ACTIVE", "CONSUMED"] } } } } });
        if (!lot) throw new NotFoundException("Inventory lot not found");
        if (["RECALLED", "EXPIRED"].includes(lot.status)) throw new ConflictException("Inventory lot cannot be recalled from its current status");
        if (await tx.lotRecall.findFirst({ where: { inventoryLotId: lot.id, status: "ACTIVE" } })) throw new ConflictException("Inventory lot already has an active recall");
        const remainingAvailable = Prisma.Decimal.max(0, lot.inventoryBalance.quantityAvailable.minus(lot.quantityAvailable));
        const balance = await tx.inventoryBalance.update({ where: { id: lot.inventoryBalanceId }, data: { quantityAvailable: remainingAvailable, availabilityStatus: availability(Number(remainingAvailable)), version: { increment: 1 } } });
        const recalledLot = await tx.inventoryLot.update({ where: { id: lot.id }, data: { status: "RECALLED", quantityAvailable: 0, version: { increment: 1 } } });
        const affectedReservationIds = lot.reservations.map(({ id }) => id);
        const recall = await tx.lotRecall.create({ data: { inventoryLotId: lot.id, supplierOrganizationId, reason: input.reason, source: input.source, severity: input.severity, comment: input.comment ?? null, affectedReservations: affectedReservationIds, createdById: context.actorId } });
        if (lot.offerId && Number(balance.quantityAvailable) <= 0) await tx.offerPublication.updateMany({ where: { offerId: lot.offerId, status: "PUBLISHED", offer: { supplierOrganizationId } }, data: { status: "PAUSED", marketplaceVisible: false, blockedReason: `Lot recall ${recall.id}` } });
        await tx.auditLog.create({ data: { ...context, action: "inventory.lot.recalled", entityType: "InventoryLot", entityId: lot.id, before: lot, after: { lot: recalledLot, recall, affectedReservationIds } } });
        await tx.outboxEvent.create({ data: { aggregateType: "InventoryLot", aggregateId: lot.id, eventType: "InventoryLotRecalled", payload: { supplierOrganizationId, lotId: lot.id, recallId: recall.id, severity: input.severity, affectedReservationIds } } });
        return { recall, lot: recalledLot, balance, affectedReservationIds };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictException("Inventory lot already has an active recall");
      throw error;
    }
  }

  async resolveRecall(supplierOrganizationId: string, recallId: string, input: ResolveLotRecallInput, context: SupplierActorContext) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    const recall = await this.prisma.lotRecall.findFirst({ where: { id: recallId, supplierOrganizationId }, include: { inventoryLot: true } });
    if (!recall) throw new NotFoundException("Lot recall not found");
    if (recall.status !== "ACTIVE") throw new ConflictException("Lot recall is already resolved");
    return this.prisma.$transaction(async (tx) => {
      const resolved = await tx.lotRecall.update({ where: { id: recallId }, data: { status: "RESOLVED", comment: input.comment, resolvedAt: new Date() } });
      await tx.inventoryLot.update({ where: { id: recall.inventoryLotId }, data: { status: "UNDER_REVIEW", version: { increment: 1 } } });
      await tx.auditLog.create({ data: { ...context, action: "inventory.lot_recall.resolved", entityType: "LotRecall", entityId: recallId, before: recall, after: resolved } });
      await tx.outboxEvent.create({ data: { aggregateType: "InventoryLot", aggregateId: recall.inventoryLotId, eventType: "InventoryLotRecallResolved", payload: { supplierOrganizationId, lotId: recall.inventoryLotId, recallId } } });
      return resolved;
    });
  }
}
