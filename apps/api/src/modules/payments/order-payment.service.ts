import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { OrderCardPaymentInput, OrderCardPaymentResult, OrderPaymentOptions } from "@marketplace/schemas";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { AccessControlService } from "../access-control/access-control.service";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";
import { supplierOrderPayableMinor } from "../commerce/order-proposal-payment";
import { agreedPlatformaPlan, platformaTestEnabled } from "../commerce/platforma-delivery-trips";
import { PaymentAdapterRegistry } from "./adapters/payment-adapter-registry.service";
import { PaymentMerchantService } from "./payment-merchant.service";
import { orderPaymentBlock } from "./order-payment.rules";

const include = {
  transferClaims: true,
  items: { include: { reservation: { include: { externalReservation: true } } } },
  paymentAllocation: { include: { paymentIntent: { include: { sessions: { orderBy: { createdAt: "desc" as const } } } } } },
  paymentAllocations: { where: { status: "FAILED" as const, activeSupplierOrderId: null }, select: { paymentIntentId: true },
    orderBy: { updatedAt: "desc" as const }, take: 1 },
};
type Order = Prisma.SupplierOrderGetPayload<{ include: typeof include }>;
type Intent = NonNullable<Order["paymentAllocation"]>["paymentIntent"];

function result(intent: Intent): OrderCardPaymentResult {
  const session = intent.sessions.find(item => item.status === "ACTIVE" && (!item.expiresAt || item.expiresAt > new Date()));
  return { paymentIntentId: intent.id, method: intent.cardPayerType === "INDIVIDUAL" ? "PERSONAL_CARD" : "CORPORATE_CARD", status: intent.status,
    checkoutUrl: intent.status === "PENDING" ? session?.checkoutUrl ?? null : null };
}

@Injectable()
export class OrderPaymentService {
  constructor(private readonly prisma: PrismaService, private readonly access: AccessControlService,
    private readonly registry: PaymentAdapterRegistry, private readonly merchants: PaymentMerchantService) {}

  private async visible(orderId: string, context: SupplierActorContext) {
    if (!context.actorId || !context.organizationId || !await this.access.hasAll(context.actorId, context.organizationId, ["order.approve", "payment.view"]))
      throw new ForbiddenException("Недостаточно прав для оплаты заказа");
    const membership = await this.prisma.organizationMembership.findUnique({
      where: { userId_organizationId: { userId: context.actorId, organizationId: context.organizationId } },
      select: { status: true, branchId: true },
    });
    if (membership?.status !== "ACTIVE") throw new ForbiddenException("Требуется активное членство в клинике");
    const order = await this.prisma.supplierOrder.findFirst({ where: { id: orderId, buyerOrganizationId: context.organizationId,
      ...(membership.branchId ? { buyerBranchId: membership.branchId } : {}) }, include });
    if (!order) throw new NotFoundException("Заказ не найден");
    return order;
  }

  private async merchant(supplierOrganizationId: string) {
    const accounts = await this.prisma.paymentMerchantAccount.findMany({ where: { organizationId: supplierOrganizationId,
      onboardingStatus: "ACTIVE", verificationStatus: "VERIFIED", payoutStatus: "READY", provider: { status: "ACTIVE", code: { not: "MOCK" } } },
      include: { provider: true }, orderBy: { createdAt: "asc" } });
    return accounts.find(account => { try { this.registry.resolve(account.provider); return true; } catch { return false; } }) ?? null;
  }

  async options(orderId: string, context: SupplierActorContext): Promise<OrderPaymentOptions> {
    const order = await this.visible(orderId, context);
    const testDelivery = agreedPlatformaPlan(order.agreedProposalSnapshot);
    const reason = testDelivery && !platformaTestEnabled(order) ? "Тестовая доставка недоступна." : orderPaymentBlock(order);
    const account = reason || testDelivery ? null : await this.merchant(order.supplierOrganizationId);
    const cardReason = reason ?? (testDelivery ? "Тестовый график поддерживает перевод за товар." : account ? null : "Поставщик пока не подключил оплату картой.");
    const declinedCardPaymentId = !order.paymentAllocation ? order.paymentAllocations[0]?.paymentIntentId : undefined;
    return { orderId, version: order.version, selectable: !reason, reason,
      methods: [
        { method: "CORPORATE_CARD", available: !cardReason, reason: cardReason },
        { method: "BANK_TRANSFER", available: !reason, reason },
        { method: "PERSONAL_CARD", available: !cardReason, reason: cardReason },
      ], cardPayment: order.paymentAllocation ? result(order.paymentAllocation.paymentIntent) : null,
      ...(declinedCardPaymentId ? { declinedCardPaymentId } : {}) };
  }

  async start(orderId: string, input: OrderCardPaymentInput, context: SupplierActorContext): Promise<OrderCardPaymentResult> {
    const order = await this.visible(orderId, context);
    if (agreedPlatformaPlan(order.agreedProposalSnapshot)) throw new ConflictException("Тестовый график поддерживает перевод за товар.");
    const payer = input.method === "PERSONAL_CARD" ? "INDIVIDUAL" : "ORGANIZATION";
    let intent = order.paymentAllocation?.paymentIntent;
    if (!intent) {
      const reason = orderPaymentBlock(order);
      if (reason) throw new ConflictException(reason);
      const account = await this.merchant(order.supplierOrganizationId);
      if (!account) throw new ConflictException("Поставщик пока не подключил оплату картой.");
      await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "SupplierOrder" WHERE id = ${orderId}::uuid FOR UPDATE`;
        const current = await tx.supplierOrder.findFirstOrThrow({ where: { id: orderId, buyerOrganizationId: context.organizationId }, include });
        if (agreedPlatformaPlan(current.agreedProposalSnapshot)) throw new ConflictException("Тестовый график поддерживает перевод за товар.");
        if (current.paymentAllocation) {
          if (current.paymentAllocation.paymentIntent.cardPayerType !== payer) throw new ConflictException("Способ уже зафиксирован начатой оплатой.");
          return;
        }
        const blocked = orderPaymentBlock(current);
        if (blocked || current.version !== input.expectedVersion) throw new ConflictException(blocked ?? "Заказ изменился. Обновите условия оплаты.");
        const freshAccount = await tx.paymentMerchantAccount.findFirst({ where: { id: account.id, onboardingStatus: "ACTIVE", verificationStatus: "VERIFIED", payoutStatus: "READY", provider: { status: "ACTIVE" } } });
        if (!freshAccount) throw new ConflictException("Оплата картой временно недоступна.");
        const gross = supplierOrderPayableMinor(current);
        if (BigInt(gross) <= 0n) throw new ConflictException("В заказе нет суммы к оплате.");
        const payment = await tx.paymentIntent.create({ data: { buyerOrganizationId: current.buyerOrganizationId, providerId: account.providerId,
          cardPayerType: payer, totalAmountMinor: gross, currency: current.currency, idempotencyKey: input.idempotencyKey, expiresAt: new Date(Date.now() + 30 * 60_000) } });
        // Marketplace commission accrues on receipt; card payment does not collect it.
        await tx.paymentAllocation.create({ data: { paymentIntentId: payment.id, supplierOrderId: orderId,
          recipientOrganizationId: current.supplierOrganizationId, merchantAccountId: account.id, grossAmountMinor: gross,
          platformFeeMinor: 0, netAmountMinor: gross } });
        await tx.supplierOrder.update({ where: { id: orderId }, data: { paymentStatus: "PROCESSING", version: { increment: 1 } } });
        const details = { orderId, paymentIntentId: payment.id, method: input.method, buyerOrganizationId: current.buyerOrganizationId, totalAmountMinor: gross };
        await tx.auditLog.create({ data: { ...context, action: "payment.intent.created", entityType: "PaymentIntent", entityId: payment.id, after: details } });
        await tx.outboxEvent.create({ data: { aggregateType: "PaymentIntent", aggregateId: payment.id, eventType: "PaymentIntentCreated", payload: details } });
      }).catch(error => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictException("Ключ оплаты уже использован. Обновите состояние заказа.");
        throw error;
      });
      intent = (await this.visible(orderId, context)).paymentAllocation!.paymentIntent;
    }
    if (intent.cardPayerType !== payer) throw new ConflictException("Способ уже зафиксирован начатой оплатой.");
    if (intent.status !== "PENDING") return result(intent);
    if (intent.expiresAt && intent.expiresAt <= new Date()) throw new ConflictException("Срок оплаты истёк. Обновите заказ для проверки результата.");
    // The stored intent fixes buyer, amount and payer across retries and reloads.
    await this.merchants.createSession(intent.id, { idempotencyKey: `order-session:${intent.id}` }, context);
    return result((await this.visible(orderId, context)).paymentAllocation!.paymentIntent);
  }
}
