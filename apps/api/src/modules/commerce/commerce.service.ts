import {offerDeliveryAvailability} from '../logistics/delivery-availability';
import { fullyReceived } from "../trust-commerce/order-review-eligibility";
import { CartDeliveryService } from '../logistics/cart-delivery.service';
import { v5 as uuidv5 } from "uuid";
import { createPurchaseDraftSchema, orderQuantitySchema, orderLineQuantityLimit, parseFulfillmentQuantity, type CreatePurchaseDraftRequest } from "@marketplace/schemas";
import { orderConfirmationConflict as isSerializableConflict } from "./order-confirmation-conflict";
import { revalidateOrderConfirmation } from "./order-confirmation-revalidation";
import { supplierCalendarSnapshot } from "./supplier-calendar.service";
import { supplierProcessingStart, supplierResponseDeadline } from "./supplier-calendar-rules";
import { waybillPreviewVisibility } from "../documents/shipment-waybill.rules";
import { createActiveCart } from "./create-active-cart";
import { metricFact, recordCheckoutMetrics } from "./commerce-metric-facts";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import type {
  AddCartItemInput,
  CheckoutCartInput,
  ConfirmSupplierOrderInput,
  CreateCartInput,
  UpdateCartItemRequest,
  CartVersionRequest,
  RepriceCartRequest,
  RecoverCartRequest,
} from "@marketplace/schemas";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { InventoryService } from "../inventory/inventory.service";
import { ExternalReservationsService } from "../integrations/external-reservations.service";
import { ComplianceService } from "../compliance/compliance.service";
import { resolveCartOffer } from "./resolve-cart-offer";
import {
  SupplierAccessService,
  type SupplierActorContext,
} from "../suppliers/supplier-access.service";
import {
  calculateLineTotal,
  cartItemSnapshot,
  compareCartLineSnapshots,
  resolveSupplierOrderState,
  type CartLineSnapshot,
} from "./commerce-rules";
import { MarketplaceAgreementsService } from "../agreements/marketplace-agreements.service";
import { documentReferenceInclude, hasConsistentDocumentReferences, withoutReferenceRelations } from "../documents/document-reference-graph";
import { assertOrganizationProfileComplete } from "../organizations/organization-profile.service";
import { recoveredCartId, recoverFailedCart } from "./cart-recovery";
import { claimCheckoutPromotion, releaseCheckoutPromotions } from "../promotions/checkout-promotions";
import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const cartTransactionAttempts = 5;

function waitForCartRetry(attempt: number) {
  return delay(50 * attempt + randomInt(40));
}

@Injectable()
export class CommerceService {
  private readonly logger = new Logger(CommerceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly externalReservations: ExternalReservationsService,
    private readonly supplierAccess: SupplierAccessService,
    private readonly compliance: ComplianceService,
    private readonly agreements: MarketplaceAgreementsService,
    private readonly cartDelivery?: CartDeliveryService,
  ) {}

  private async isOperator(organizationId: string) {
    return Boolean(
      await this.prisma.organizationCapability.findUnique({
        where: {
          organizationId_capability: {
            organizationId,
            capability: "MARKETPLACE_OPERATOR",
          },
        },
      }),
    );
  }

  private async assertBuyerAccess(
    buyerOrganizationId: string,
    context: SupplierActorContext,
  ) {
    if (
      buyerOrganizationId !== context.organizationId &&
      !(await this.isOperator(context.organizationId))
    )
      throw new ForbiddenException(
        "Buyer data belongs to another organization",
      );
    const buyer = await this.prisma.organization.findUnique({
      where: { id: buyerOrganizationId },
      include: { capabilities: true },
    });
    if (!buyer) throw new NotFoundException("Buyer organization not found");
    if (!buyer.capabilities.some(({ capability }) => capability === "BUYER"))
      throw new BadRequestException(
        "Organization does not have BUYER capability",
      );
    return buyer;
  }

  private async resolveCurrentOffer(
    buyerOrganizationId: string, offerId: string, quantity: number, _context: SupplierActorContext,
    expectedCurrency?: string, db: Prisma.TransactionClient = this.prisma,
  ) {
    return resolveCartOffer(db, this.agreements, buyerOrganizationId, offerId, quantity, expectedCurrency);
  }

  private async resolveOffer(
    buyerOrganizationId: string,
    offerId: string,
    quantity: number,
    context: SupplierActorContext,
    expectedCurrency?: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const current = await this.resolveCurrentOffer(
      buyerOrganizationId,
      offerId,
      quantity,
      context,
      expectedCurrency,
      db,
    );
    const availability=await offerDeliveryAvailability(db,[offerId]);
    if(!availability[0]?.methods.length)throw new ConflictException('Для товара не настроен доступный способ получения. Выберите другое предложение.');
    if (!current.balance)
      throw new ConflictException(
        "No fresh warehouse balance can fulfill this quantity",
      );
    if (current.balance._count.lots > 0 && !current.lot)
      throw new ConflictException(
        "No single active FEFO lot can fulfill this quantity",
      );
    await this.compliance.assertOfferAllowed(
      buyerOrganizationId,
      current.offer.id,
      current.balance.warehouseId,
      current.lot?.id ?? null,
      context,
    );
    return { ...current, balance: current.balance };
  }

  async marketplaceOffers(
    buyerOrganizationId: string,
    context: SupplierActorContext,
  ) {
    await this.assertBuyerAccess(buyerOrganizationId, context);
    const activeSupplierIds = await this.agreements.activeSupplierIds();
    const offers = await this.prisma.supplierOffer.findMany({
      where: {
        supplierOrganizationId: { in: activeSupplierIds },
        supplier: {
          organization: {
            status: "ACTIVE",
            capabilities: { some: { capability: "SUPPLIER" } },
          },
        },
        status: "ACTIVE",
        publication: {
          is: {
            status: { in: ["PUBLISHED", "RESTRICTED"] },
            marketplaceVisible: true,
          },
        },
        inventoryBalances: {
          some: { freshnessStatus: "FRESH", quantityAvailable: { gt: 0 } },
        },
      },
      include: {
        publication: true,
        supplier: { include: { organization: true } },
        productVariant: { include: { product: true } },
        prices: {
          where: { status: "ACTIVE" },
          orderBy: { validFrom: "desc" },
          take: 1,
        },
        inventoryBalances: {
          where: { freshnessStatus: "FRESH", quantityAvailable: { gt: 0 } },
          include: { warehouse: true },
        },
      },
      orderBy: { updatedAt: "desc" },
    });
    return offers.filter(
      (offer) =>
        !Array.isArray(offer.publication?.allowedBuyerIds) ||
        offer.publication.allowedBuyerIds.length === 0 ||
        offer.publication.allowedBuyerIds.includes(buyerOrganizationId),
    );
  }

  async carts(buyerOrganizationId: string, context: SupplierActorContext) {
    await this.assertBuyerAccess(buyerOrganizationId, context);
    const carts = await this.prisma.cart.findMany({
      where: { buyerOrganizationId },
      include: {
        items: {
          include: {
            offer: {
              include: {
                supplier: { include: { organization: true } },
                productVariant: { include: { product: true } },
              },
            },
          },
        },
        checkout: true,
      },
      orderBy: { createdAt: "desc" },
    });
    const ids = new Set(carts.map(cart => cart.id));
    return carts.map(cart => ({ ...cart, recoveredCartId: cart.checkout?.status === "FAILED" && ids.has(recoveredCartId(cart.id)) ? recoveredCartId(cart.id) : null }));
  }

  async recoverCart(cartId: string, input: RecoverCartRequest, context: SupplierActorContext) {
    const source = await this.requireCart(cartId, context);
    return recoverFailedCart(this.prisma, cartId, source.buyerOrganizationId, input.expectedVersion, context);
  }

  async createCart(
    buyerOrganizationId: string,
    input: CreateCartInput,
    context: SupplierActorContext,
  ) {
    await this.assertBuyerAccess(buyerOrganizationId, context);
    await assertOrganizationProfileComplete(this.prisma, buyerOrganizationId);
    return createActiveCart(this.prisma, buyerOrganizationId, input, context);
  }

  async getCart(cartId: string, context: SupplierActorContext) {
    return this.requireCart(cartId, context);
  }

  async createPurchaseDraft(buyerOrganizationId: string, input: CreatePurchaseDraftRequest, context: SupplierActorContext) {
    await this.assertBuyerAccess(buyerOrganizationId, context);
    await assertOrganizationProfileComplete(this.prisma, buyerOrganizationId);
    const id = uuidv5(`${buyerOrganizationId}:${context.actorId}:${input.requestId}`, '37e00de1-8a51-4b37-a87f-e11e21b978fd');
    const replay = async () => {
      const existing = await this.prisma.cart.findUnique({ where: { id } });
      if (!existing) return null;
      const saved = createPurchaseDraftSchema.safeParse(existing.purchaseDraftRequest);
      if (existing.buyerOrganizationId !== buyerOrganizationId || existing.createdById !== context.actorId || !saved.success || saved.data.offerId !== input.offerId || saved.data.quantity !== input.quantity)
        throw new ConflictException('Purchase request key was already used with different content');
      return this.requireCart(id, context);
    };
    const existing = await replay();
    if (existing) return existing;
    const resolved = await this.resolveOffer(buyerOrganizationId, input.offerId, input.quantity, context);
    try {
      await this.prisma.$transaction(async tx => {
        await tx.cart.create({ data: { id, buyerOrganizationId, createdById: context.actorId,
          status: 'DRAFT', currency: resolved.decision.currency!, purchaseDraftRequest: input,
          items: { create: { offerId: input.offerId, quantity: input.quantity,
            unitPriceMinor: resolved.decision.amountMinor!, totalPriceMinor: resolved.total,
            currency: resolved.decision.currency!, priceSource: resolved.decision.source,
            priceRuleId: resolved.decision.ruleId, pricingSnapshot: resolved.pricingSnapshot } },
        } });
        await tx.auditLog.create({ data: { ...context, action: 'purchase.draft.created', entityType: 'Cart', entityId: id, after: input } });
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      const raced = await replay();
      if (raced) return raced;
      throw error;
    }
    return this.requireCart(id, context);
  }

  private async requireCart(cartId: string, context: SupplierActorContext) {
    const owner = await this.prisma.cart.findUnique({ where: { id: cartId }, select: { buyerOrganizationId: true } });
    if (!owner) throw new NotFoundException("Cart not found");
    await this.assertBuyerAccess(owner.buyerOrganizationId, context);
    await assertOrganizationProfileComplete(this.prisma, owner.buyerOrganizationId);
    const cart = await this.prisma.cart.findUnique({
      where: { id: cartId },
      include: { items: { include: { offer: { include: { supplier: { include: { organization: true } }, productVariant: { include: { product: true } } } } } }, checkout: true },
    });
    if (!cart) throw new NotFoundException("Cart not found");
    return cart;
  }

  private cartConflict() {
    return new ConflictException({ code: "CART_VERSION_CONFLICT", message: "Корзина изменилась или уже оформляется. Обновите корзину и проверьте изменения перед повтором." });
  }

  private assertCartVersion(cart: { version: number; status: string; checkout: unknown }, version = cart.version) {
    if (!["ACTIVE", "DRAFT"].includes(cart.status) || cart.checkout || cart.version !== version) throw this.cartConflict();
  }

  private async claimCartVersion(tx: Prisma.TransactionClient, cartId: string, version: number, status: "ACTIVE" | "DRAFT" | "CHECKED_OUT" | "ABANDONED" = "ACTIVE") {
    // Parent row is the serialization point for all item writes and checkout.
    const claimed = await tx.cart.updateMany({
      where: { id: cartId, version, status, checkout: { is: null } },
      data: { version: { increment: 1 } },
    });
    if (claimed.count !== 1) throw this.cartConflict();
  }

  async postponeItem(cartId:string,itemId:string,input:CartVersionRequest,context:SupplierActorContext){
    const cart=await this.requireCart(cartId,context);
    const targetId=uuidv5(`postpone:${cart.buyerOrganizationId}:${cartId}:${itemId}:${input.expectedVersion}`,'37e00de1-8a51-4b37-a87f-e11e21b978fd');
    const existing=await this.prisma.cart.findUnique({where:{id:targetId}});
    if(existing)return this.requireCart(targetId,context);
    this.assertCartVersion(cart,input.expectedVersion);
    const item=cart.items.find(row=>row.id===itemId);
    if(!item)throw new NotFoundException('Позиция не найдена в этой корзине');
    try {
      await this.prisma.$transaction(async tx=>{
        await this.claimCartVersion(tx,cart.id,input.expectedVersion,cart.status);
        await tx.cart.create({data:{id:targetId,buyerOrganizationId:cart.buyerOrganizationId,createdById:context.actorId,status:'DRAFT',currency:cart.currency,
          items:{create:{offerId:item.offerId,quantity:item.quantity,unitPriceMinor:item.unitPriceMinor,totalPriceMinor:item.totalPriceMinor,currency:item.currency,priceSource:item.priceSource,priceRuleId:item.priceRuleId,pricingSnapshot:item.pricingSnapshot as Prisma.InputJsonValue}}}});
        await tx.cartItem.delete({where:{id:itemId}});
        await tx.auditLog.create({data:{...context,action:'cart.item.postponed',entityType:'Cart',entityId:cart.id,before:{itemId,version:cart.version},after:{targetCartId:targetId,version:cart.version+1}}});
      });
    } catch(error) {
      if(await this.prisma.cart.findUnique({where:{id:targetId}}))return this.requireCart(targetId,context);
      throw error;
    }
    return this.requireCart(targetId,context);
  }

  async changeItem(cartId: string, itemId: string, input: UpdateCartItemRequest | CartVersionRequest, context: SupplierActorContext) {
    const cart = await this.requireCart(cartId, context);
    this.assertCartVersion(cart, input.expectedVersion);
    const item = cart.items.find(candidate => candidate.id === itemId);
    const quantity = "quantity" in input ? input.quantity : undefined;
    if (quantity !== undefined && !orderQuantitySchema.safeParse(quantity).success)
      throw new BadRequestException("Количество должно быть больше 0 и не более 100, до 6 знаков после запятой");
    if (!item && quantity !== undefined) throw new NotFoundException("Позиция не найдена в этой корзине");
    // Retrying an already satisfied operation at the CURRENT version is a no-op.
    if (!item || (quantity !== undefined && item.quantity.eq(quantity))) return cart;
    return this.prisma.$transaction(async tx => {
      await this.claimCartVersion(tx, cart.id, input.expectedVersion, cart.status);
      if (quantity === undefined) await tx.cartItem.delete({ where: { id: item.id } });
      else await tx.cartItem.update({ where: { id: item.id }, data: {
        quantity, totalPriceMinor: calculateLineTotal(item.unitPriceMinor.toString(), quantity),
        // Keep the accepted price/rules snapshot. Validation must expose later changes.
      } });
      await tx.auditLog.create({ data: { ...context, action: quantity === undefined ? "cart.item.removed" : "cart.item.quantity_changed", entityType: "Cart", entityId: cart.id,
        before: { itemId, quantity: item.quantity.toString(), version: cart.version },
        after: { itemId, quantity: quantity === undefined ? null : String(quantity), version: cart.version + 1 },
      } });
      return tx.cart.findUniqueOrThrow({ where: { id: cart.id }, include: { items: { include: { offer: { include: { supplier: { include: { organization: true } }, productVariant: { include: { product: true } } } } } }, checkout: true } });
    });
  }

  async addItem(
    cartId: string,
    input: AddCartItemInput,
    context: SupplierActorContext,
  ) {
    const cart = await this.requireCart(cartId, context);
    this.assertCartVersion(cart);
    const resolved = await this.resolveOffer(
      cart.buyerOrganizationId,
      input.offerId,
      input.quantity,
      context,
      cart.currency,
    );
    return this.prisma.$transaction(async (tx) => {
      await this.claimCartVersion(tx, cartId, cart.version, cart.status);
      const item = await tx.cartItem.upsert({
        where: { cartId_offerId: { cartId, offerId: input.offerId } },
        update: {
          quantity: input.quantity,
          unitPriceMinor: resolved.decision.amountMinor!,
          totalPriceMinor: resolved.total,
          currency: resolved.decision.currency!,
          priceSource: resolved.decision.source,
          priceRuleId: resolved.decision.ruleId,
          pricingSnapshot: resolved.pricingSnapshot,
        },
        create: {
          cartId,
          offerId: input.offerId,
          quantity: input.quantity,
          unitPriceMinor: resolved.decision.amountMinor!,
          totalPriceMinor: resolved.total,
          currency: resolved.decision.currency!,
          priceSource: resolved.decision.source,
          priceRuleId: resolved.decision.ruleId,
          pricingSnapshot: resolved.pricingSnapshot,
        },
      });
      await tx.auditLog.create({
        data: {
          ...context,
          action: "cart.item.priced",
          entityType: "Cart",
          entityId: cartId,
          after: { item, pricingSnapshot: resolved.pricingSnapshot },
        },
      });
      return item;
    });
  }

  async validateCart(cartId: string, context: SupplierActorContext) {
    const cart = await this.requireCart(cartId, context);
    if (!["ACTIVE", "DRAFT"].includes(cart.status))
      throw new ConflictException("Only an active cart can be validated");
    return (await this.resolveCart(cart, context)).validation;
  }

  private async resolveCart(
    cart: Awaited<ReturnType<CommerceService["requireCart"]>>,
    context: SupplierActorContext,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const validatedAt = new Date().toISOString();
    const items = await Promise.all(
      cart.items.map(async (item) => {
        const previous = cartItemSnapshot(item);
        try {
          const result = await this.resolveCurrentOffer(
            cart.buyerOrganizationId,
            item.offerId,
            Number(item.quantity),
            context,
            cart.currency,
            db,
          );
          const current = result.pricingSnapshot;
          const changes = compareCartLineSnapshots(previous, current);
          const canFulfill = current.fulfillmentStatus === "AVAILABLE";
          const requiresAcceptance =
            changes.includes("PRICE") || changes.includes("OFFER_RULES");
          const message =
            current.fulfillmentStatus === "OUT_OF_STOCK"
              ? "Товар закончился у поставщика"
              : current.fulfillmentStatus === "INSUFFICIENT_STOCK"
                ? "Текущего остатка недостаточно для выбранного количества"
                : changes.includes("PRICE")
                  ? "Цена товара изменилась — подтвердите новую цену"
                  : changes.includes("OFFER_RULES")
                    ? "Условия предложения изменились — проверьте и подтвердите изменения"
                  : changes.includes("STOCK")
                    ? "Остаток товара изменился"
                    : null;
          return {
            item,
            result,
            cartItemId: item.id,
            offerId: item.offerId,
            status:
              changes.length > 0
                ? ("CHANGED" as const)
                : ("UNCHANGED" as const),
            changes,
            previous,
            current,
            canCheckout: canFulfill && !requiresAcceptance,
            requiresAcceptance,
            message,
          };
        } catch (error) {
          if (!(error instanceof NotFoundException || error instanceof ForbiddenException ||
            error instanceof BadRequestException || error instanceof ConflictException)) throw error;
          return {
            item,
            result: null,
            cartItemId: item.id,
            offerId: item.offerId,
            status: "UNAVAILABLE" as const,
            changes: ["AVAILABILITY" as const],
            previous,
            current: null,
            canCheckout: false,
            requiresAcceptance: false,
            message: error.message,
          };
        }
      }),
    );
    return {
      lines: items.map(({ item, result }) => ({ item, result })),
      validation: {
      cartId: cart.id,
      cartVersion: cart.version,
      validatedAt,
      hasChanges: items.some(({ status }) => status !== "UNCHANGED"),
      requiresAcceptance: items.some(
        ({ requiresAcceptance }) => requiresAcceptance,
      ),
      canCheckout: items.length > 0 && items.every(({ canCheckout }) => canCheckout),
      items: items.map(({ item: _item, result: _result, ...validation }) => validation),
      },
    };
  }

  async reprice(cartId: string, context: SupplierActorContext, expectedVersion?: number, acceptedItems?: RepriceCartRequest["acceptedItems"]) {
    const cart = await this.requireCart(cartId, context);
    this.assertCartVersion(cart, expectedVersion);
    if (acceptedItems?.some(({ cartItemId }) => !cart.items.some(({ id }) => id === cartItemId)))
      throw new BadRequestException("Accepted item does not belong to this cart");
    const update = () => this.prisma.$transaction(async (tx) => {
      await this.claimCartVersion(tx, cartId, cart.version, cart.status);
      const current = await this.resolveCart(cart, context, tx);
      const resolved = current.lines.filter(
        (line): line is typeof line & { result: NonNullable<typeof line.result> } => line.result !== null,
      );
      for (const line of resolved) {
        const accepted = acceptedItems?.find(({ cartItemId }) => cartItemId === line.item.id)?.snapshot ?? cartItemSnapshot(line.item);
        const changes = compareCartLineSnapshots(accepted, line.result.pricingSnapshot);
        if (changes.includes("PRICE") || changes.includes("OFFER_RULES"))
          throw new ConflictException({
            code: "CART_REVALIDATION_REQUIRED",
            message: "Offer terms changed since they were displayed; review the latest values before accepting",
            validation: current.validation,
          });
      }
      for (const line of resolved)
        await tx.cartItem.update({
          where: { id: line.item.id },
          data: {
            unitPriceMinor: line.result.decision.amountMinor!,
            totalPriceMinor: line.result.total,
            currency: line.result.decision.currency!,
            priceSource: line.result.decision.source,
            priceRuleId: line.result.decision.ruleId,
            pricingSnapshot: line.result.pricingSnapshot,
          },
        });
      await tx.auditLog.create({
        data: {
          ...context,
          action: "cart.repriced",
          entityType: "Cart",
          entityId: cartId,
          before: {
            version: cart.version,
            items: cart.items.map((item) => ({
              id: item.id,
              pricingSnapshot: item.pricingSnapshot,
            })),
          },
          after: {
            itemCount: resolved.length,
            skippedItemCount: cart.items.length - resolved.length,
          },
        },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    for (let attempt = 1; ; attempt += 1) {
      try {
        await update();
        return this.requireCart(cartId, context);
      } catch (error) {
        if (!isSerializableConflict(error)) throw error;
        if (attempt >= cartTransactionAttempts) throw this.cartConflict();
        await waitForCartRetry(attempt);
      }
    }
  }

  async checkout(
    cartId: string,
    input: CheckoutCartInput,
    context: SupplierActorContext,
  ) {
    const cart = await this.requireCart(cartId, context);
    if (cart.checkout) {
      if (cart.checkout.idempotencyKey !== input.idempotencyKey)
        throw new ConflictException(
          "Cart was already checked out with another idempotency key",
        );
      return this.getCheckout(cart.checkout.id, context);
    }
    if (!["ACTIVE", "DRAFT"].includes(cart.status))
      throw new ConflictException("Cart is not active");
    if (cart.status === "DRAFT" && !input.deliveryRequest && !input.deliveryPlan)
      throw new BadRequestException('Укажите способ доставки перед отправкой поставщику');
    this.assertCartVersion(cart, input.expectedVersion);
    if (cart.items.length === 0) throw new BadRequestException("Cart is empty");
    let created: {
      checkoutId: string;
      supplierCount: number;
      hasPromotions: boolean;
      orders: Array<{id: string; supplierOrganizationId: string; responseStartedAt: Date}>;
      reservations: Array<{
        supplierOrganizationId: string;
        balanceId: string;
        lotId: string | null;
        quantity: number;
        itemId: string;
      }>;
    };
    const create = () =>
      this.prisma.$transaction(
        async (tx) => {
          await this.claimCartVersion(tx, cartId, cart.version, cart.status);
          if(input.deliveryPlan && input.deliveryRequest) throw new BadRequestException("Выберите один план доставки.");
          const requestedPlan=input.deliveryPlan??(input.deliveryRequest?[...new Set(cart.items.map(x=>x.offer.supplierOrganizationId))].map(supplier=>({offerIds:cart.items.filter(x=>x.offer.supplierOrganizationId===supplier).map(x=>x.offerId),request:input.deliveryRequest!})):undefined);
          if (input.deliveryPlan && !this.cartDelivery) throw new ConflictException('Проверка плана доставки недоступна. Повторите позже.');
          if (!requestedPlan && this.cartDelivery) await this.cartDelivery.assertPurchasable(tx,cartId,context);
          const deliveryPlan=requestedPlan&&this.cartDelivery?await this.cartDelivery.preparePlan(tx,cartId,requestedPlan,context,cart.version+1):null;
          let deliveryRequest = input.deliveryRequest;
          let singleDeliveryWarehouseId: string | undefined;
          if (input.deliveryRequest?.method === 'CDEK_SANDBOX'&&!deliveryPlan) {
            if (!this.cartDelivery) throw new ConflictException('Расчёт доставки недоступен.');
            const checked = await this.cartDelivery.assertSelection(tx, cartId, input.deliveryRequest, context, cart.version + 1);
            deliveryRequest = {...input.deliveryRequest, snapshot:checked.snapshot};
            singleDeliveryWarehouseId = checked.warehouseId;
          }
          // All price/offer/packaging reads share this transaction's snapshot.
          // Never resolve prices again after validating the accepted cart.
          const resolved = await this.resolveCart(cart, context, tx);
          const { validation } = resolved;
          if (validation.requiresAcceptance)
            throw new ConflictException({
              code: "CART_REVALIDATION_REQUIRED",
              message: "Cart prices or offer rules changed; accept the latest values before checkout",
              validation,
            });
          if (!validation.canCheckout)
            throw new ConflictException({
              code: "CART_ITEMS_UNAVAILABLE",
              message: "One or more cart items are unavailable in the requested quantity",
              validation,
            });
          const lines = resolved.lines.filter(
            (line): line is typeof line & { result: NonNullable<typeof line.result> } => line.result !== null,
          );
          for (const { result } of lines) {
            const deliveryWarehouseId=deliveryPlan?.warehouses.get(result.offer.id) ?? singleDeliveryWarehouseId;
            if (deliveryWarehouseId && (result.balance?.warehouseId !== deliveryWarehouseId || (result.promotion?.gift && result.promotion.gift.balance.warehouseId !== deliveryWarehouseId))) throw new ConflictException('Склад отгрузки изменился. Уточните транспортную упаковку у поставщика и пересчитайте доставку.');
            if (!result.balance) throw new ConflictException("No fresh warehouse balance can fulfill this quantity");
            await this.compliance.assertOfferAllowed(cart.buyerOrganizationId,
              result.offer.id, result.balance.warehouseId, result.lot?.id ?? null, context, tx);
            if (result.promotion?.gift) await this.compliance.assertOfferAllowed(cart.buyerOrganizationId,
              result.promotion.gift.offer.id, result.promotion.gift.balance.warehouseId, result.promotion.gift.lot?.id ?? null, context, tx);
          }
          const total = lines.reduce((sum, line) => sum.plus(line.result.total), new Prisma.Decimal(0));
          const groups = new Map<string, typeof lines>();
          for (const line of lines) groups.set(line.result.offer.supplierOrganizationId,
            [...(groups.get(line.result.offer.supplierOrganizationId) ?? []), line]);
          const checkout = await tx.checkout.create({
            data: {
              cartId,
              buyerOrganizationId: cart.buyerOrganizationId,
              totalAmountMinor: total,
              currency: cart.currency,
              idempotencyKey: input.idempotencyKey,
              pricingSnapshot: lines.map(({ item, result }) => ({
                cartItemId: item.id,
                ...result.pricingSnapshot,
              })),
            },
          });
          const reservations: Array<{
            supplierOrganizationId: string;
            balanceId: string;
            lotId: string | null;
            quantity: number;
            itemId: string;
          }> = [];
          let sequence = 0;
          const orders: Array<{id: string; supplierOrganizationId: string; responseStartedAt: Date}> = [];
          for (const [supplierOrganizationId, supplierLines] of groups) {
            sequence += 1;
            const subtotal = supplierLines.reduce(
              (sum, line) => sum.plus(line.result.total),
              new Prisma.Decimal(0),
            );
            const framework = await tx.buyerSupplierAgreement.findFirst({
              where: {
                supplierOrganizationId,
                buyerOrganizationId: cart.buyerOrganizationId,
                status: { in: ["ACTIVE", "NON_RENEWING"] },
                startsAt: { lte: new Date() },
                endsAt: { gt: new Date() },
              },
              orderBy: { endsAt: "desc" },
            });
            const responseCalendar = await supplierCalendarSnapshot(tx, supplierOrganizationId);
            const responseStartedAt = supplierProcessingStart(new Date(), responseCalendar.calendar);
            const buyerMembership = cart.createdById ? await tx.organizationMembership.findUnique({
              where: { userId_organizationId: { userId: cart.createdById, organizationId: cart.buyerOrganizationId } }, select: { branchId: true },
            }) : null;
            const order = await tx.supplierOrder.create({
              data: {
                deliveryRequest: deliveryPlan?.requests.get(supplierOrganizationId) ?? deliveryRequest ?? Prisma.DbNull,
                buyerBranchId: buyerMembership?.branchId ?? null,
                responseCalendar: responseCalendar as unknown as Prisma.InputJsonValue,
                responseStartedAt,
                responseDeadlineAt: supplierResponseDeadline(responseStartedAt, responseCalendar.calendar),
                checkoutId: checkout.id,
                supplierOrganizationId,
                buyerOrganizationId: cart.buyerOrganizationId,
                buyerSupplierAgreementId: framework?.id ?? null,
                transactionMode: framework ? "FRAMEWORK_AGREEMENT" : "ONE_TIME",
                orderNumber: `SO-${checkout.id.replaceAll("-", "").slice(0, 12).toUpperCase()}-${String(sequence).padStart(2, "0")}`,
                subtotalAmountMinor: subtotal,
                currency: cart.currency,
              },
            });
            orders.push({id: order.id, supplierOrganizationId, responseStartedAt});
            for (const { item, result } of supplierLines) {
              if (!result.balance) throw new ConflictException("No fresh warehouse balance can fulfill this quantity");
              const orderItem = await tx.supplierOrderItem.create({
                data: {
                  supplierOrderId: order.id,
                  cartItemId: item.id,
                  offerId: item.offerId,
                  productVariantId: result.offer.productVariantId,
                  warehouseId: result.balance.warehouseId,
                  inventoryLotId: result.lot?.id ?? null,
                  quantity: item.quantity,
                  unitPriceMinor: result.decision.amountMinor!,
                  totalPriceMinor: result.total,
                  currency: cart.currency,
                  offerSnapshot: {
                    offerId: result.offer.id,
                    offerVersion: result.offer.version,
                    supplierOrganizationId,
                    confirmationMode: result.offer.confirmationMode,
                    pricing: result.pricingSnapshot,
                  },
                  inventorySnapshot: {
                    balanceId: result.balance.id,
                    balanceVersion: result.balance.version,
                    warehouseId: result.balance.warehouseId,
                    quantityAvailable:
                      result.balance.quantityAvailable.toString(),
                    freshnessStatus: result.balance.freshnessStatus,
                    lotId: result.lot?.id ?? null,
                    lotNumber: result.lot?.lotNumber ?? null,
                  },
                },
              });
              reservations.push({
                supplierOrganizationId,
                balanceId: result.balance.id,
                lotId: result.lot?.id ?? null,
                quantity: Number(item.quantity),
                itemId: orderItem.id,
              });
              if (result.promotion) {
                await claimCheckoutPromotion(tx, result.promotion.snapshot, { quantity: item.quantity.toString(), buyerId: cart.buyerOrganizationId,
                  checkoutId: checkout.id, orderId: order.id, itemId: orderItem.id, currency: cart.currency });
                const gift = result.promotion.gift;
                if (gift) {
                  const giftItem = await tx.supplierOrderItem.create({ data: { supplierOrderId: order.id, giftForItemId: orderItem.id,
                    offerId: gift.offer.id, productVariantId: gift.offer.productVariantId, warehouseId: gift.balance.warehouseId,
                    inventoryLotId: gift.lot?.id ?? null, quantity: gift.quantity, unitPriceMinor: 0, totalPriceMinor: 0, currency: cart.currency,
                    offerSnapshot: { giftForItemId: orderItem.id, promotion: result.promotion.snapshot },
                    inventorySnapshot: { balanceId: gift.balance.id, warehouseId: gift.balance.warehouseId, lotId: gift.lot?.id ?? null } } });
                  reservations.push({ supplierOrganizationId, balanceId: gift.balance.id, lotId: gift.lot?.id ?? null, quantity: Number(gift.quantity), itemId: giftItem.id });
                }
              }
            }
          }
          await tx.auditLog.create({
            data: {
              ...context,
              action: "checkout.started",
              entityType: "Checkout",
              entityId: checkout.id,
              after: {
                totalAmountMinor: total.toString(),
                supplierCount: groups.size,
              },
            },
          });
          return { checkoutId: checkout.id, supplierCount: groups.size, reservations, orders, hasPromotions: lines.some(line => Boolean(line.result.promotion)) };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    for (let attempt = 1; ; attempt += 1) {
      try {
        created = await create();
        break;
      } catch (error) {
        const response = error instanceof ConflictException ? error.getResponse() : null;
        const staleCart = response !== null && typeof response === "object" && "code" in response && response.code === "CART_VERSION_CONFLICT";
        const serializationConflict = isSerializableConflict(error);
        const duplicate = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
        if (!serializationConflict && !duplicate && !staleCart) throw error;

        const raced = await this.prisma.checkout.findUnique({ where: { cartId } });
        if (raced && raced.idempotencyKey === input.idempotencyKey) return this.getCheckout(raced.id, context);
        if (raced) throw new ConflictException("Cart was checked out concurrently");
        // Only the rolled-back SQL transaction can be retried. Reserving inventory
        // and calling external systems begin after it commits.
        if (serializationConflict && attempt < cartTransactionAttempts) {
          await waitForCartRetry(attempt);
          continue;
        }
        if (staleCart) throw error;
        throw new ConflictException("Checkout conflicted with a concurrent transaction; retry the request");
      }
    }

    const reservedIds: string[] = [];
    try {
      for (const request of created.reservations) {
        const reservation = await this.inventory.reserveForOrder(
          request.supplierOrganizationId,
          request.balanceId,
          {
            quantity: request.quantity,
            idempotencyKey: `checkout:${created.checkoutId}:${request.itemId}`,
            ttlMinutes: 30,
            inventoryLotId: request.lotId,
            referenceType: "SupplierOrderItem",
            referenceId: request.itemId,
          },
          request.itemId,
          context,
        );
        reservedIds.push(reservation.id);
        await this.externalReservations.ensure(reservation.id);
      }
    } catch (error) {
      await Promise.allSettled(
        reservedIds.map(async (id) => {
          try {
            await this.externalReservations.release(id);
          } finally {
            await this.inventory.releaseReservation(id, context);
          }
        }),
      );
      const reason =
        error instanceof Error ? error.message : "Inventory reservation failed";
      await this.prisma.$transaction(async tx => {
        await tx.supplierOrderItem.updateMany({
          where: { supplierOrder: { checkoutId: created.checkoutId } },
          data: { status: "CANCELLED" },
        });
        await tx.supplierOrder.updateMany({
          where: { checkoutId: created.checkoutId },
          data: { status: "CANCELLED" },
        });
        await tx.checkout.update({
          where: { id: created.checkoutId },
          data: { status: "FAILED", failureReason: reason },
        });
        await tx.cart.update({
          where: { id: cartId },
          data: { status: "ABANDONED", version: { increment: 1 } },
        });
        if (created.hasPromotions) await releaseCheckoutPromotions(tx, created.checkoutId);
      });
      this.logger.warn(`Checkout reservation failed: ${reason}`);
      throw new ConflictException("Checkout failed because inventory could not be reserved");
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.checkout.update({
        where: { id: created.checkoutId },
        data: { status: "COMPLETED" },
      });
      await recordCheckoutMetrics(tx, created.checkoutId);
      for (const order of created.orders) {
        await tx.outboxEvent.create({data: {
          aggregateType: 'SupplierOrder', aggregateId: order.id, eventType: 'SupplierOrderCreated',
          availableAt: order.responseStartedAt,
          payload: {supplierOrganizationId: order.supplierOrganizationId, supplierOrderId: order.id, notificationAt: order.responseStartedAt.toISOString()},
        }});
      }
      await tx.cart.update({
        where: { id: cartId },
        data: { status: "CHECKED_OUT", version: { increment: 1 } },
      });
      await tx.outboxEvent.create({
        data: {
          aggregateType: "Checkout",
          aggregateId: created.checkoutId,
          eventType: "CheckoutCompleted",
          payload: {
            buyerOrganizationId: cart.buyerOrganizationId,
            cartId,
            checkoutId: created.checkoutId,
            supplierOrderCount: created.supplierCount,
          },
        },
      });
    });
    return this.getCheckout(created.checkoutId, context);
  }

  async getCheckout(checkoutId: string, context: SupplierActorContext) {
    const checkout = await this.prisma.checkout.findUnique({
      where: { id: checkoutId },
      include: {
        cart: { include: { items: true } },
        supplierOrders: {
          include: {
            supplier: true,
            buyerSupplierAgreement: true,
            items: {
              include: {
                reservation: { include: { externalReservation: true } },
                offer: {
                  include: { productVariant: { include: { product: true } } },
                },
              },
            },
            paymentAllocation: true,
            documents: {
              include: documentReferenceInclude,
              where: { AND: [waybillPreviewVisibility()], kind: { in: ["ORDER_SPECIFICATION", "INVOICE", "WAYBILL"] } },
              orderBy: [{ kind: "asc" }, { version: "desc" }],
            },
          },
        },
        paymentIntent: {
          include: {
            provider: true,
            allocations: { include: { recipient: true } },
            attempts: true,
          },
        },
      },
    });
    if (!checkout) throw new NotFoundException("Checkout not found");
    await this.assertBuyerAccess(checkout.buyerOrganizationId, context);
    return { ...checkout, supplierOrders: checkout.supplierOrders.map((order) => ({ ...order,
      documents: order.documents.filter(hasConsistentDocumentReferences).map(withoutReferenceRelations) })) };
  }

  async supplierOrders(context: SupplierActorContext, checkoutId?: string) {
    const operator = await this.isOperator(context.organizationId);
    const orders = await this.prisma.supplierOrder.findMany({
      where: {
        ...(checkoutId ? { checkoutId } : {}),
        ...(operator
          ? {}
          : {
              OR: [
                { supplierOrganizationId: context.organizationId },
                { buyerOrganizationId: context.organizationId },
              ],
            }),
      },
      include: {
        supplier: true,
        buyer: true,
        buyerSupplierAgreement: true,
        items: {
          include: {
            reservation: { include: { externalReservation: true } },
            warehouse: true,
            offer: {
              include: { productVariant: { include: { product: true } } },
            },
          },
        },
        paymentAllocation: true,
        shipments: {
          include: {
            warehouse: true,
            items: true,
            fulfillmentSteps: { orderBy: { sequence: "asc" } },
          },
          orderBy: { createdAt: "desc" },
        },
        documents: {
          include: documentReferenceInclude,
          where: { AND: [waybillPreviewVisibility()], kind: { in: ["ORDER_SPECIFICATION", "INVOICE", "WAYBILL"] } },
          orderBy: [{ kind: "asc" }, { version: "desc" }],
        },
      },
      orderBy: { createdAt: "desc" },
    });
    return orders.map((order) => ({ ...order, documents: order.documents.filter(hasConsistentDocumentReferences).map(withoutReferenceRelations) }));
  }

  async buyerOrders(
    buyerOrganizationId: string,
    context: SupplierActorContext,
  ) {
    await this.assertBuyerAccess(buyerOrganizationId, context);
    const orders = await this.prisma.supplierOrder.findMany({
      where: { buyerOrganizationId },
      include: {
        supplier: true,
        buyer: true,
        items: {
          include: {
            reservation: { include: { externalReservation: true } },
            warehouse: true,
            offer: {
              include: { productVariant: { include: { product: true } } },
            },
          },
        },
        paymentAllocation: true,
        shipments: {
          include: {
            warehouse: true,
            items: true,
            fulfillmentSteps: { orderBy: { sequence: "asc" } },
          },
          orderBy: { createdAt: "desc" },
        },
        documents: {
          include: documentReferenceInclude,
          where: { AND: [waybillPreviewVisibility()], kind: { in: ["ORDER_SPECIFICATION", "INVOICE", "WAYBILL"] } },
          orderBy: [{ kind: "asc" }, { version: "desc" }],
        },
      },
      orderBy: { createdAt: "desc" },
    });
    return orders.map((order) => ({ ...order, reviewEligible: fullyReceived(order), documents: order.documents.filter(hasConsistentDocumentReferences).map(withoutReferenceRelations) }));
  }

  async confirmSupplierOrder(
    orderId: string,
    input: ConfirmSupplierOrderInput,
    context: SupplierActorContext,
  ) {
    const order = await this.prisma.supplierOrder.findUnique({
      where: { id: orderId },
      include: {
        checkout: { include: { paymentIntent: true } },
        items: {
          include: { reservation: { include: { externalReservation: true } } },
        },
      },
    });
    if (!order) throw new NotFoundException("Supplier order not found");
    if ((order.proposalState ?? "NONE") !== "NONE") throw new ConflictException("Для этого заказа используйте актуальное предложение изменений");
    await this.supplierAccess.assertCanManage(
      order.supplierOrganizationId,
      context,
    );
    await this.agreements.assertActive(order.supplierOrganizationId);
    const decisions = new Map(
      input.decisions.map((decision) => [decision.itemId, decision]),
    );
    if (
      decisions.size !== order.items.length ||
      order.items.some((item) => !decisions.has(item.id))
    )
      throw new BadRequestException(
        "A decision is required for every supplier order item",
      );
    const normalized = order.items.map((item) => {
      const decision = decisions.get(item.id)!;
      if (parseFulfillmentQuantity(String(decision.acceptedQuantity), orderLineQuantityLimit(item.quantity.toString(), item.giftForItemId)) === null)
        throw new BadRequestException("Количество покупаемой позиции не может превышать 100 и заказанное; подарок ограничен условиями акции");
      return {
        item,
        acceptedQuantity: decision.acceptedQuantity,
        reasonCode: new Prisma.Decimal(decision.acceptedQuantity).lessThan(item.quantity) ? (decision.reasonCode ?? "OTHER") : null,
        reason: new Prisma.Decimal(decision.acceptedQuantity).lessThan(
          item.quantity,
        )
          ? (decision.reason ?? null)
          : null,
      };
    });
    const status = resolveSupplierOrderState(
      normalized.map(({ item, acceptedQuantity, reason }) => ({
        quantity: item.quantity.toString(),
        acceptedQuantity,
        reason,
      })),
    );
    if (status === "PARTIALLY_CONFIRMED") throw new ConflictException("Опубликуйте полное предложение изменений с окончательной стоимостью доставки");
    if (order.status !== "AWAITING_CONFIRMATION") {
      if (
        order.status === status &&
        normalized.every(
          ({ item, acceptedQuantity, reason, reasonCode }) =>
            new Prisma.Decimal(item.acceptedQuantity).equals(
              acceptedQuantity,
            ) && item.decisionReason === reason && (item.decisionReasonCode ?? (reason ? "OTHER" : null)) === reasonCode,
        )
      )
        return order;
      throw new ConflictException(
        "Supplier order was already confirmed with another decision",
      );
    }
    const subtotal = normalized.reduce(
      (sum, { item, acceptedQuantity }) =>
        sum.plus(
          calculateLineTotal(item.unitPriceMinor.toString(), acceptedQuantity),
        ),
      new Prisma.Decimal(0),
    );
    if (
      !subtotal.equals(order.subtotalAmountMinor) &&
      order.checkout.paymentIntent
    )
      throw new ConflictException(
        "Supplier order quantity cannot change after payment processing starts",
      );
    for (const { item, acceptedQuantity } of normalized) {
      if (
        new Prisma.Decimal(acceptedQuantity).greaterThan(0) &&
        item.reservation?.externalReservation &&
        item.reservation.externalReservation.status !== "ACTIVE"
      )
        throw new ConflictException(
          "External inventory reservation must be active before supplier confirmation",
        );
      const releaseQuantity = new Prisma.Decimal(item.quantity).minus(
        acceptedQuantity,
      );
      if (
        releaseQuantity.greaterThan(0) &&
        item.reservation?.externalReservation
      )
        throw new ConflictException(
          "Partial confirmation for externally reserved inventory requires the integration release workflow",
        );
    }
    const confirm = () =>
      this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT "id"
          FROM "SupplierOrder"
          WHERE "id" = ${order.id}::uuid
          FOR UPDATE
        `;
        const current = await tx.supplierOrder.findUniqueOrThrow({
          where: { id: order.id },
          include: {
            checkout: { include: { paymentIntent: true } },
            items: {
              include: {
                reservation: { include: { externalReservation: true } },
              },
            },
          },
        });
        const currentNormalized = current.items.map((item) => {
          const decision = decisions.get(item.id)!;
          return {
            item,
            acceptedQuantity: decision.acceptedQuantity,
            reasonCode: new Prisma.Decimal(decision.acceptedQuantity).lessThan(item.quantity) ? (decision.reasonCode ?? "OTHER") : null,
            reason: new Prisma.Decimal(decision.acceptedQuantity).lessThan(
              item.quantity,
            )
              ? (decision.reason ?? null)
              : null,
          };
        });
        if (current.status !== "AWAITING_CONFIRMATION") {
          if (
            current.status === status &&
            currentNormalized.every(
              ({ item, acceptedQuantity, reason, reasonCode }) =>
                new Prisma.Decimal(item.acceptedQuantity).equals(
                  acceptedQuantity,
                ) && item.decisionReason === reason && (item.decisionReasonCode ?? (reason ? "OTHER" : null)) === reasonCode,
            )
          )
            return current;
          throw new ConflictException(
            "Supplier order was already confirmed with another decision",
          );
        }
        if (
          !subtotal.equals(current.subtotalAmountMinor) &&
          current.checkout.paymentIntent
        )
          throw new ConflictException(
            "Supplier order quantity cannot change after payment processing starts",
          );
        if ((current.proposalState ?? "NONE") !== "NONE") throw new ConflictException("Для этого заказа используйте актуальное предложение изменений");
        if (status === "CONFIRMED" && !current.checkout.paymentIntent) {
          await revalidateOrderConfirmation(tx, current, this.inventory, context,
            (offerId, quantity, itemId) => resolveCartOffer(tx, this.agreements, current.buyerOrganizationId, offerId, quantity, current.currency,
              { redemption: { orderId: current.id, checkoutId: current.checkoutId, itemId } }),
            (offerId, warehouseId, lotId) => this.compliance.assertOfferAllowed(current.buyerOrganizationId, offerId, warehouseId, lotId, context));
        }
        for (const { item, acceptedQuantity } of currentNormalized) {
          const releaseQuantity = new Prisma.Decimal(item.quantity).minus(
            acceptedQuantity,
          );
          if (
            new Prisma.Decimal(acceptedQuantity).greaterThan(0) &&
            item.reservation?.externalReservation &&
            item.reservation.externalReservation.status !== "ACTIVE"
          )
            throw new ConflictException(
              "External inventory reservation must be active before supplier confirmation",
            );
          if (
            releaseQuantity.greaterThan(0) &&
            item.reservation?.externalReservation
          )
            throw new ConflictException(
              "Partial confirmation for externally reserved inventory requires the integration release workflow",
            );
          if (releaseQuantity.greaterThan(0) && item.reservation)
            await this.inventory.releaseReservationInTransaction(
              tx,
              item.reservation.id,
              context,
              releaseQuantity.toNumber(),
            );
        }
        for (const { item, acceptedQuantity, reason, reasonCode } of currentNormalized)
          await tx.supplierOrderItem.update({
            where: { id: item.id },
            data: {
              acceptedQuantity,
              decisionReason: reason,
              decisionReasonCode: reasonCode,
              totalPriceMinor: calculateLineTotal(
                item.unitPriceMinor.toString(),
                acceptedQuantity,
              ),
              status: new Prisma.Decimal(acceptedQuantity).greaterThan(0)
                ? "CONFIRMED"
                : "REJECTED",
            },
          });
        await tx.supplierOrder.update({
          where: { id: order.id },
          data: {
            status,
            subtotalAmountMinor: subtotal,
            ...(current.responseStartedAt && !current.responseReceivedAt ? { responseReceivedAt: new Date() } : {}),
            version: { increment: 1 },
          },
        });
        const otherOrders = await tx.supplierOrder.aggregate({
          where: { checkoutId: current.checkoutId, id: { not: current.id } },
          _sum: { subtotalAmountMinor: true },
        });
        if (status !== "REJECTED") await metricFact(tx, order.id, `confirmed:${order.id}`, "CONFIRMED", BigInt(subtotal.toFixed(0)));
        for (const code of new Set(currentNormalized.map(value => value.reasonCode).filter((value): value is "PRICE" | "STOCK" | "OTHER" => value !== null)))
          await metricFact(tx, order.id, `refused:${order.id}:${code}`, `REFUSED_${code}`);
        const checkoutTotal = subtotal.plus(
          otherOrders._sum.subtotalAmountMinor ?? 0,
        );
        await tx.checkout.update({
          where: { id: current.checkoutId },
          data: { totalAmountMinor: checkoutTotal },
        });
        await tx.auditLog.create({
          data: {
            ...context,
            action: "supplier_order.confirmed",
            entityType: "SupplierOrder",
            entityId: order.id,
            before: current,
            after: {
              status,
              subtotalAmountMinor: subtotal.toString(),
              checkoutTotalAmountMinor: checkoutTotal.toString(),
              decisions: input.decisions,
            },
          },
        });
        await tx.outboxEvent.create({
          data: {
            aggregateType: "SupplierOrder",
            aggregateId: order.id,
            eventType: "SupplierOrderConfirmed",
            payload: {
              supplierOrganizationId: order.supplierOrganizationId,
              buyerOrganizationId: order.buyerOrganizationId,
              status,
              subtotalAmountMinor: subtotal.toString(),
              checkoutTotalAmountMinor: checkoutTotal.toString(),
              decisions: input.decisions,
            },
          },
        });
        return tx.supplierOrder.findUniqueOrThrow({
          where: { id: order.id },
          include: {
            items: {
              include: {
                reservation: { include: { externalReservation: true } },
              },
            },
          },
        });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await confirm();
      } catch (error) {
        if (!isSerializableConflict(error)) throw error;
      }
    }
    throw new ConflictException(
      "Supplier order confirmation conflicted with a concurrent transaction; retry the request",
    );
  }
}
