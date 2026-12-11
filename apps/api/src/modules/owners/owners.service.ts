import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { SavedList } from "@marketplace/schemas";
import { v5 as uuidv5 } from "uuid";
import { PrismaService } from "../../platform/prisma/prisma.service";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";

@Injectable()
export class OwnersService {
  constructor(private readonly prisma: PrismaService) {}

  async buyerDashboard(context: SupplierActorContext) {
    const organizationId = context.organizationId;
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const [activeCart, pendingOrders, recentOrders, budgets, savedLists, spend] = await Promise.all([
      this.prisma.cart.findFirst({ where: { buyerOrganizationId: organizationId, status: "ACTIVE" }, include: { items: true }, orderBy: { updatedAt: "desc" } }),
      this.prisma.supplierOrder.count({ where: { buyerOrganizationId: organizationId, status: { in: ["AWAITING_CONFIRMATION", "CONFIRMED", "PARTIALLY_CONFIRMED", "RESERVED", "AWAITING_PAYMENT", "PAID", "ASSEMBLING", "READY_TO_SHIP", "SHIPPED", "IN_TRANSIT"] } } }),
      this.prisma.supplierOrder.findMany({ where: { buyerOrganizationId: organizationId }, include: { supplier: { select: { displayName: true } }, items: { select: { offerId: true, quantity: true, acceptedQuantity: true } } }, orderBy: { createdAt: "desc" }, take: 8 }),
      this.prisma.purchaseBudget.findMany({ where: { organizationId, periodStart: { lte: now }, periodEnd: { gte: now } }, orderBy: { periodEnd: "asc" } }),
      this.prisma.savedList.count({ where: { organizationId } }),
      this.prisma.supplierOrder.aggregate({ where: { buyerOrganizationId: organizationId, createdAt: { gte: monthStart }, paymentStatus: { in: ["PAID", "PARTIALLY_REFUNDED"] } }, _sum: { subtotalAmountMinor: true }, _count: true }),
    ]);
    return { activeCart: activeCart ? { id: activeCart.id, itemCount: activeCart.items.length, updatedAt: activeCart.updatedAt } : null, pendingOrders, recentOrders, budgets, savedLists, month: { orderCount: spend._count, spendMinor: spend._sum.subtotalAmountMinor ?? 0, currency: "KZT" } };
  }

  async supplierDashboard(context: SupplierActorContext) {
    const organizationId = context.organizationId;
    const now = new Date();
    const since = new Date(now.getTime() - 30 * 86_400_000);
    const [orders, revenue, offers, stale, integrations, payouts, promotions, lost] = await Promise.all([
      this.prisma.supplierOrder.count({ where: { supplierOrganizationId: organizationId, status: { in: ["AWAITING_CONFIRMATION", "CONFIRMED", "PARTIALLY_CONFIRMED", "RESERVED", "AWAITING_PAYMENT", "PAID", "ASSEMBLING", "READY_TO_SHIP"] } } }),
      this.prisma.supplierOrder.aggregate({ where: { supplierOrganizationId: organizationId, createdAt: { gte: since }, paymentStatus: { in: ["PAID", "PARTIALLY_REFUNDED"] } }, _sum: { subtotalAmountMinor: true }, _count: true }),
      this.prisma.supplierOffer.count({ where: { supplierOrganizationId: organizationId, status: "ACTIVE", publication: { marketplaceVisible: true } } }),
      this.prisma.inventoryBalance.count({ where: { supplierOrganizationId: organizationId, freshnessStatus: { in: ["STALE", "UNKNOWN"] } } }),
      this.prisma.integrationConnection.findMany({ where: { supplierOrganizationId: organizationId }, select: { id: true, provider: true, status: true, lastSuccessAt: true, lastErrorAt: true, lastError: true, consecutiveFailures: true }, orderBy: { updatedAt: "desc" } }),
      this.prisma.payout.groupBy({ by: ["status", "currency"], where: { paymentAllocation: { recipientOrganizationId: organizationId } }, _sum: { amountMinor: true }, _count: true }),
      this.prisma.promotion.count({ where: { supplierOrganizationId: organizationId, status: "ACTIVE", startsAt: { lte: now }, endsAt: { gt: now } } }),
      this.prisma.supplierOrderItem.aggregate({ where: { supplierOrder: { supplierOrganizationId: organizationId, createdAt: { gte: since } }, status: { in: ["REJECTED", "CANCELLED"] } }, _sum: { totalPriceMinor: true }, _count: true }),
    ]);
    return { pendingOrders: orders, last30Days: { orderCount: revenue._count, revenueMinor: revenue._sum.subtotalAmountMinor ?? 0, lostOrderItems: lost._count, estimatedLostSalesMinor: lost._sum.totalPriceMinor ?? 0, currency: "KZT" }, activeOffers: offers, staleInventory: stale, activePromotions: promotions, integrations, payouts };
  }

  async lists(context: SupplierActorContext) {
    await this.assertSavedListBuyer(context);
    const lists = await this.prisma.savedList.findMany({ where: { organizationId: context.organizationId }, orderBy: [{ isDefault: "desc" }, { updatedAt: "desc" }] });
    if (!lists.length) return [];
    const items = await this.prisma.savedListItem.findMany({ where: { listId: { in: lists.map(({ id }) => id) } }, orderBy: { createdAt: "asc" } });
    const offers = await this.prisma.supplierOffer.findMany({
      where: this.savedListOfferWhere([...new Set(items.map(item => item.offerId))], context.organizationId),
      select: {
        id: true, supplierSku: true, saleUnit: { select: { symbol: true } },
        supplier: { select: { organization: { select: { displayName: true } } } },
        productVariant: { select: { id: true, product: { select: { id: true, canonicalName: true } } } },
      },
    });
    const offerById = new Map(offers.map(offer => [offer.id, {
      productId: offer.productVariant.product.id, variantId: offer.productVariant.id,
      productName: offer.productVariant.product.canonicalName, supplierName: offer.supplier.organization.displayName,
      sku: offer.supplierSku, unit: offer.saleUnit?.symbol ?? null,
    }]));
    const itemsByList = new Map<string, Array<typeof items[number] & { offer: SavedList["items"][number]["offer"] }>>();
    for (const item of items) {
      const group = itemsByList.get(item.listId) ?? [];
      group.push({ ...item, offer: offerById.get(item.offerId) ?? null });
      itemsByList.set(item.listId, group);
    }
    return lists.map(list => ({ ...list, items: itemsByList.get(list.id) ?? [] }));
  }

  async createList(input: { name: string; isDefault: boolean; requestId?: string }, context: SupplierActorContext) {
    await this.assertSavedListBuyer(context);
    const id = input.requestId ? uuidv5(`${context.organizationId}:${context.actorId}:${input.requestId}`, "45ab5367-0ec8-4cba-b01f-08ea02eb58c6") : undefined;
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${context.organizationId}::uuid FOR UPDATE`;
      if (id) {
        const existing = await tx.savedList.findFirst({ where: { id, organizationId: context.organizationId, createdById: context.actorId } });
        if (existing) {
          const prior = await tx.auditLog.findFirst({ where: { organizationId: context.organizationId, entityId: id, action: "saved_list.created" }, select: { after: true } });
          const original = prior?.after;
          if (!original || typeof original !== "object" || Array.isArray(original) || original.name !== input.name || original.isDefault !== input.isDefault)
            throw new ConflictException("Запрос сохранения уже использован для другого списка.");
          return existing;
        }
      }
      if (input.isDefault) await tx.savedList.updateMany({ where: { organizationId: context.organizationId, isDefault: true }, data: { isDefault: false } });
      const list = await tx.savedList.create({ data: { id, organizationId: context.organizationId, createdById: context.actorId, name: input.name, isDefault: input.isDefault } });
      await tx.auditLog.create({ data: { ...context, action: "saved_list.created", entityType: "SavedList", entityId: list.id, after: input } });
      return list;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  private async assertSavedListBuyer(context: SupplierActorContext) {
    const buyer = await this.prisma.organization.findFirst({ where: {
      id: context.organizationId, status: "ACTIVE", capabilities: { some: { capability: "BUYER" } },
    }, select: { id: true } });
    if (!buyer) throw new ForbiddenException("Сохранённые списки доступны в кабинете клиники.");
  }

  private savedListOfferWhere(ids: string[], buyerId: string): Prisma.SupplierOfferWhereInput {
    return {
      id: { in: ids }, status: "ACTIVE",
      productVariant: { status: "ACTIVE", product: { status: "ACTIVE" } },
      supplier: { organization: { status: "ACTIVE", capabilities: { some: { capability: "SUPPLIER" } } } },
      publication: { is: { marketplaceVisible: true, status: { in: ["PUBLISHED", "RESTRICTED"] }, OR: [
        { allowedBuyerIds: { equals: Prisma.AnyNull } }, { allowedBuyerIds: { equals: [] } }, { allowedBuyerIds: { array_contains: [buyerId] } },
      ] } },
    };
  }

  private async requireList(listId: string, context: SupplierActorContext) {
    await this.assertSavedListBuyer(context);
    const list = await this.prisma.savedList.findFirst({ where: { id: listId, organizationId: context.organizationId } });
    if (!list) throw new NotFoundException("Saved list not found");
    return list;
  }

  async upsertListItem(listId: string, input: { offerId: string; quantity: number; note?: string | null }, context: SupplierActorContext) {
    await this.requireList(listId, context);
    const offer = await this.prisma.supplierOffer.findFirst({ where: this.savedListOfferWhere([input.offerId], context.organizationId), select: { id: true } });
    if (!offer) throw new NotFoundException("Published offer not found");
    return this.prisma.savedListItem.upsert({ where: { listId_offerId: { listId, offerId: input.offerId } }, update: { quantity: input.quantity, note: input.note }, create: { listId, offerId: input.offerId, quantity: input.quantity, note: input.note } });
  }

  async removeListItem(listId: string, itemId: string, context: SupplierActorContext) {
    await this.requireList(listId, context);
    const removed = await this.prisma.savedListItem.deleteMany({ where: { id: itemId, listId } });
    if (!removed.count) throw new NotFoundException("Позиция списка не найдена.");
    return { deleted: true };
  }

  costCenters(context: SupplierActorContext) { return this.prisma.costCenter.findMany({ where: { organizationId: context.organizationId }, orderBy: { code: "asc" } }); }

  async createCostCenter(input: { code: string; name: string; managerId?: string | null }, context: SupplierActorContext) {
    try { return await this.prisma.costCenter.create({ data: { organizationId: context.organizationId, ...input } }); }
    catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictException("Cost center code already exists"); throw error; }
  }

  budgets(context: SupplierActorContext) { return this.prisma.purchaseBudget.findMany({ where: { organizationId: context.organizationId }, orderBy: [{ periodStart: "desc" }, { name: "asc" }] }); }

  async createBudget(input: { costCenterId?: string | null; name: string; periodStart: string; periodEnd: string; limitMinor: number; currency: string }, context: SupplierActorContext) {
    if (input.costCenterId && !await this.prisma.costCenter.findFirst({ where: { id: input.costCenterId, organizationId: context.organizationId, status: "ACTIVE" } })) throw new NotFoundException("Cost center not found");
    return this.prisma.purchaseBudget.create({ data: { organizationId: context.organizationId, costCenterId: input.costCenterId, name: input.name, periodStart: new Date(input.periodStart), periodEnd: new Date(input.periodEnd), limitMinor: input.limitMinor, currency: input.currency } });
  }
}
