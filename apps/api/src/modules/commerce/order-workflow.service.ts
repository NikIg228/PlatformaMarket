import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { transferCorrectionSchema } from "@marketplace/schemas";
import type { OrderWorkflowCommand, OrderWorkflowResult } from "@marketplace/schemas";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { environment } from "../../platform/config/environment";
import { AccessControlService } from "../access-control/access-control.service";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";
import { lockInventoryBalances, lotIsUsable } from "../inventory/lot-eligibility";
import { canUseOrderStock, consumeOrderStock, extendOrderStock, unpaidOrderStock } from "./manual-order-stock";
import { applyPaidPart, paidPartAvailable } from "./order-paid-parts";
import { agreedSupplierTrips, allocateFirstTrip } from "./supplier-delivery-trips";
import { agreedPlatformaPlan, bookPlatformaTrips, changePlatformaTrip, platformaDeliveryProgress, platformaTestEnabled } from "./platforma-delivery-trips";
import { assertPlatformaHandover, executePlatformaDelivery } from "./platforma-delivery-execution";
import { testWaybillEnabled } from "../documents/shipment-waybill.rules";
import { orderReservationState } from "../inventory/reservation-lifecycle";
import { ensureManualReviewCase, manualInvoiceHoldEnd, releaseManualInvoiceHold } from "../inventory/manual-invoice-reservation";
import { InventoryService } from "../inventory/inventory.service";
import { supplierCalendarSnapshot } from "./supplier-calendar.service";
import { supplierInvoiceDeadline, supplierReviewDeadline } from "./supplier-calendar-rules";
import { closedReturnStatuses, pickupDefectReplacementSchema, pickupDefectWaitHoldStatuses, supplierCalendarFieldsSchema } from "@marketplace/schemas";
import { manualPaymentSummary, maxMinorAmount, partialCancellationRefundMinor } from "./manual-payment-rules";
import { paymentPolicy } from "./supplier-payment-policy.service";
import { createPaymentDispute, notifyPaymentReview } from "./payment-review.service";
import { paymentReduction } from "./order-payment-reduction";
import { refreshFulfillmentStatus } from "../logistics/order-fulfillment-state";
import { shipmentCovered } from "../logistics/shipment-payment-coverage";
import { canRequestPartialPickupCancellation, manualReturn, manualReturnActions } from "./order-manual-return";
import { pickupDefectWait } from "./order-pickup-defect-wait";
import { pickupDefectReplacement } from "./order-pickup-defect-replacement";
import { MarketplaceAgreementsService } from "../agreements/marketplace-agreements.service";
import { ComplianceService } from "../compliance/compliance.service";
import { reorder } from "./order-reorder";
import { metricFact, receivedGoodsSnapshot, recordReceiptMetrics } from "./commerce-metric-facts";
import { recordAgentFirstReceipt } from "../onboarding/agent-receipt-window";
import { inviteOrderReviewer } from "../trust-commerce/order-review-invitation";
import { publicContactSelect, supplierOrderContacts } from "../organizations/contact-projection";
import { OrderInvoiceService } from "../documents/order-invoice.service";
import { assertProposalPaymentAllowed, supplierOrderPayableMinor } from "./order-proposal-payment";

const include = { items: { include: { reservation: { include: { externalReservation: true, inventoryLot: true } } } }, transferClaims: { orderBy: { createdAt: "asc" as const } }, paymentAllocation: true, pickupDefectWait: true };
export type Order = Prisma.SupplierOrderGetPayload<{ include: typeof include }>;
const manualPaymentStatuses: string[] = ["AWAITING_PAYMENT", "PAID", "ASSEMBLING", "READY_TO_SHIP", "SHIPPED", "IN_TRANSIT", "PARTIALLY_FULFILLED", "DELIVERED"];

@Injectable()
export class OrderWorkflowService {
  constructor(private readonly prisma: PrismaService, private readonly access: AccessControlService, private readonly invoices: OrderInvoiceService,
    private readonly inventory: InventoryService, private readonly agreements: MarketplaceAgreementsService, private readonly compliance: ComplianceService) {}

  private async visible(orderId: string, context: SupplierActorContext, operatorRead = false) {
    if (!context.actorId || !context.organizationId) throw new ForbiddenException("Требуется активная организация");
    const operator = operatorRead && Boolean(await this.prisma.organizationCapability.findUnique({ where: { organizationId_capability: { organizationId: context.organizationId, capability: "MARKETPLACE_OPERATOR" } } })) && await this.access.hasAll(context.actorId, context.organizationId, ["order.confirm"]);
    const permitted = operator || await this.access.hasAll(context.actorId, context.organizationId, ["order.create"]) || await this.access.hasAll(context.actorId, context.organizationId, ["order.confirm"]);
    if (!permitted) throw new ForbiddenException("Недостаточно прав для просмотра заказа");
    const order = await this.prisma.supplierOrder.findFirst({ where: { id: orderId, ...(operator ? {} : { OR: [{ buyerOrganizationId: context.organizationId }, { supplierOrganizationId: context.organizationId }] }) }, select: { id: true } });
    if (!order) throw new NotFoundException("Заказ не найден");
  }

  async get(orderId: string, context: SupplierActorContext) {
    await this.visible(orderId, context, true);
    const order = await this.prisma.supplierOrder.findUniqueOrThrow({ where: { id: orderId }, include: { transferCorrections: { select: { payload: true }, orderBy: { createdAt: "asc" } }, paymentAllocation: true, pickupDefectWait: true, items: { include: { reservation: { include: { externalReservation: true } }, offer: { include: { productVariant: { include: { product: true } } } }, warehouse: true } }, buyer: true, supplier: true, shipments: { include: { items: true, fulfillmentSteps: true, warehouse: true } }, transferClaims: { orderBy: { createdAt: "asc" } }, workflowEvents: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, action: true, actorId: true, organizationId: true, createdAt: true, details: true } } } });
    const { transferCorrections, transferCorrectionId, transferClaims, workflowEvents, paymentAllocation, pickupDefectWait: wait, items, ...detail } = order;
    const [policy, reductions, returns, paidParts, platformaDelivery] = await Promise.all([paymentPolicy(this.prisma, order.supplierOrganizationId),
      this.prisma.orderPaymentReduction.findMany({ where: { supplierOrderId: order.id }, orderBy: { createdAt: "asc" } }),
      this.prisma.orderManualReturn.findMany({ where: { supplierOrderId: order.id }, orderBy: { createdAt: "asc" } }),
      this.prisma.orderPaidPart.findMany({ where: { supplierOrderId: order.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
      platformaDeliveryProgress(this.prisma, order)]);
    const contactProfile = await this.prisma.organizationProfile.findUnique({ where: { organizationId: order.supplierOrganizationId }, select: { ...publicContactSelect, additionalContacts: true } });
    const disputedRefundIds = new Set(workflowEvents.flatMap(({ action, details }) =>
      action === "REPORT_MANUAL_REFUND_NOT_RECEIVED" && details && typeof details === "object" && "returnId" in details
        ? [details.returnId] : []));
    return { orderId: order.id, order: { ...detail, payableAmountMinor: supplierOrderPayableMinor(order), items: items.map(({ reservation, ...item }) => item) }, supplierContacts: supplierOrderContacts(contactProfile), version: order.version, status: order.status, paymentStatus: order.paymentStatus, paymentChannel: paymentAllocation ? "CARD" : "BANK_TRANSFER", invoiceDocumentId: order.manualInvoiceDocumentId,
      correctionPending: Boolean(transferCorrectionId), correctionTestMode: testWaybillEnabled(order),
      corrections: transferCorrections?.map(record => transferCorrectionSchema.parse(record.payload)),
      claims: transferClaims.map(({ reviewPolicySnapshot, reviewStartedAt, reportedById, remindedAt, backupNotifiedAt, correctedAmountMinor, ...claim }) =>
        ({ ...claim, receivedAmountMinor: correctedAmountMinor ?? claim.receivedAmountMinor })),
      events: workflowEvents, reservationState: orderReservationState(order),
      manualInvoiceReservation: order.manualInvoiceDocumentId && order.manualInvoiceDueAt ? {
        dueAt: order.manualInvoiceDueAt.toISOString(), reviewUntil: order.manualReviewUntil?.toISOString() ?? null,
        releasedAt: order.manualReserveReleasedAt?.toISOString() ?? null,
        timezone: supplierCalendarFieldsSchema.safeParse(order.manualInvoiceCalendar).data?.timezone,
      } : undefined,
      paymentSummary: paymentAllocation ? undefined : manualPaymentSummary(supplierOrderPayableMinor(order), transferClaims, partialCancellationRefundMinor(returns)), paymentReviewConfigured: Boolean(policy.policy),
      canRequestPartialCancellation: !transferCorrectionId && canRequestPartialPickupCancellation(order),
      ...(wait ? { pickupDefectWait: { status: wait.status, orderItemId: wait.orderItemId, quantity: wait.quantity.toString(), reason: wait.reason,
        originalReadyAt: wait.originalReadyAt.toISOString(), proposedReadyAt: wait.proposedReadyAt.toISOString(),
        acceptedAt: wait.acceptedAt?.toISOString() ?? null, stockSecuredAt: wait.stockSecuredAt?.toISOString() ?? null,
        ...(wait.replacement ? { replacement: pickupDefectReplacementSchema.parse(wait.replacement) } : {}),
        ...(wait.replacementRevision && wait.replacementDeadlineAt ? { replacementResponse: { revision: wait.replacementRevision,
          deadlineAt: wait.replacementDeadlineAt.toISOString() } } : {}) } } : {}),
      canProposePaidPart: paidPartAvailable(order, paidParts, new Date()) && !paidParts.some(part => part.status === "PENDING") &&
        !reductions.some(part => part.status === "PENDING") && !returns.some(value => !closedReturnStatuses.includes(value.status)),
      paidParts: paidParts.map(({ id, status, amountMinor, deliveryAmountMinor, itemsSnapshot }) => ({ id, status, amountMinor, deliveryAmountMinor, items: itemsSnapshot })),
      platformaDelivery,
      ...(testWaybillEnabled(order) ? { testWaybillSigning: true } : {}),
      reductions: reductions.map(({ itemsSnapshot, ...value }) => ({ ...value, items: itemsSnapshot })),
      returns: returns.map(({ itemsSnapshot, ...value }) => ({ ...value, items: itemsSnapshot, refundDisputed: disputedRefundIds.has(value.id) })) };
  }

  async execute(orderId: string, input: OrderWorkflowCommand, context: SupplierActorContext, now?: Date) {
    await this.visible(orderId, context);
    const bilateral = ["OPEN_PAYMENT_DISPUTE", "PROPOSE_PAYMENT_REDUCTION", "DECIDE_PAYMENT_REDUCTION"].includes(input.action);
    const reconcileBooking = input.action === "RECONCILE_PLATFORMA_TEST_BOOKING";
    const shipmentAction = input.action === "READY_PLATFORM_DELIVERY" || input.action === "UPDATE_PLATFORMA_TEST_CARRIER" || reconcileBooking;
    const supplierActions = ["ISSUE_INVOICE", "REQUEST_PAYMENT_DETAILS", "CONFIRM_TRANSFER", "RECORD_LATE_TRANSFER", "DECLARE_LATE_REFUND", "RECORD_TRANSFER_CHECK", "DECIDE_RETURN", "CONFIRM_PICKUP_RESUMPTION", "PROPOSE_PICKUP_DEFECT_REDUCTION", "PROPOSE_PICKUP_DEFECT_WAIT", "SECURE_PICKUP_DEFECT_STOCK", "PROPOSE_PICKUP_DEFECT_REPLACEMENT", "RECEIVE_RETURN_GOODS", "SEND_MANUAL_REFUND", "PROPOSE_PAID_PART"];
    const supplierAction = shipmentAction || supplierActions.includes(input.action);
    const permission = shipmentAction ? "shipment.manage" : ["CONFIRM_TRANSFER", "RECORD_LATE_TRANSFER", "DECLARE_LATE_REFUND", "SEND_MANUAL_REFUND"].includes(input.action) ? "payment.transfer.confirm" : input.action === "REORDER" ? "order.create" : supplierAction ? "order.confirm" : "order.approve";
    if (!bilateral && !await this.access.hasAll(context.actorId, context.organizationId, [permission])) throw new ForbiddenException("Недостаточно прав для действия с заказом");
    const requestHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "SupplierOrder" WHERE id = ${orderId}::uuid FOR UPDATE`;
      let order = await tx.supplierOrder.findUniqueOrThrow({ where: { id: orderId }, include });
      if (bilateral) {
        const partyPermission = context.organizationId === order.supplierOrganizationId ? "order.confirm" : context.organizationId === order.buyerOrganizationId ? "order.approve" : null;
        if (!partyPermission || !await this.access.hasAll(context.actorId, context.organizationId, [partyPermission])) throw new ForbiddenException("Действие недоступно этой стороне заказа");
      } else if ((supplierAction ? order.supplierOrganizationId : order.buyerOrganizationId) !== context.organizationId) throw new ForbiddenException("Действие недоступно этой стороне заказа");
      const previous = await tx.orderWorkflowEvent.findUnique({ where: { supplierOrderId_organizationId_idempotencyKey: { supplierOrderId: orderId, organizationId: context.organizationId, idempotencyKey: input.idempotencyKey } } });
      if (previous) {
        if (previous.requestHash !== requestHash || previous.actorId !== context.actorId) throw new ConflictException("Ключ повтора уже использован для другого действия");
        return previous.result as unknown as OrderWorkflowResult;
      }
      if (order.version !== input.expectedVersion) throw new ConflictException("Заказ изменился. Обновите страницу и проверьте условия");
      if (order.transferCorrectionId && !["RECEIVE_SHIPMENT", "REORDER"].includes(input.action))
        throw new ConflictException("Оплата на повторной проверке. Дождитесь решения по обращению.");
      const usesLegacyPaymentGate = input.action === "ACCEPT_COMPOSITION" || input.action === "ISSUE_INVOICE" || (input.action === "REPORT_TRANSFER" && !manualInvoiceHoldEnd(order));
      if (usesLegacyPaymentGate) assertProposalPaymentAllowed(order);
      if (usesLegacyPaymentGate && orderReservationState(order).status === "DUE")
        throw new ConflictException("Срок резерва истёк до заявления оплаты. Не переводите деньги по этому счёту; обновите заказ.");
      if (["ISSUE_INVOICE", "REPORT_TRANSFER", "CONFIRM_TRANSFER", "RECORD_LATE_TRANSFER", "CANCEL", "DECIDE_PAYMENT_REDUCTION", "DECIDE_PAID_PART"].includes(input.action)) {
        await lockInventoryBalances(tx, order.items.flatMap(item => item.reservation ? [item.reservation.inventoryBalanceId] : []));
        order = await tx.supplierOrder.findUniqueOrThrow({ where: { id: orderId }, include });
      }
      const cartId = input.action === "REORDER" ? await reorder(tx, order, context) : undefined;
      const receiptBefore = ["RECEIVE_SHIPMENT", "RECEIVE_RETURN_GOODS"].includes(input.action) ? await receivedGoodsSnapshot(tx, orderId) : null;
      const deliveryExecution = input.action === "UPDATE_PLATFORMA_TEST_CARRIER" || input.action === "CANCEL_PLATFORMA_DELIVERY"
        ? await executePlatformaDelivery(tx, order, input, new Date()) : null;
      const bookingRecovery = reconcileBooking ? await bookPlatformaTrips(tx, order.id, new Date(), input.tripNumber) : null;
      if (reconcileBooking && !bookingRecovery) throw new ConflictException("Сверка недоступна или условия партии требуют проверки оператора.");
      const appliedAt = now ?? new Date();
      const receipt = input.action === "RECEIVE_SHIPMENT" ? await this.receive(tx, order, input, context, appliedAt) : null;
      const changes = receipt?.changes ?? (deliveryExecution ? { status: await refreshFulfillmentStatus(tx, orderId) }
        : input.action === "REORDER" || reconcileBooking ? {} : await this.apply(tx, order, input, context, appliedAt));
      const updated = await tx.supplierOrder.update({ where: { id: orderId }, data: { ...changes, version: { increment: 1 } } });
      if (["CONFIRM_TRANSFER", "PAY_PLATFORM_DELIVERY", "READY_PLATFORM_DELIVERY", "DECIDE_RETURN"].includes(input.action) && agreedPlatformaPlan(order.agreedProposalSnapshot))
        await bookPlatformaTrips(tx, order.id, new Date());
      const eventId = randomUUID();
      if (receiptBefore) await recordReceiptMetrics(tx, orderId, eventId, receiptBefore, input.action === "RECEIVE_SHIPMENT" ? "RECEIVED" : "RETURNED", appliedAt);
      if (receipt?.quantities.length && environment().DEPLOYMENT_PROFILE === "go_live")
        await inviteOrderReviewer(tx, order, context.actorId, appliedAt);
      if (updated.status === "CANCELLED" && order.status !== "CANCELLED") await metricFact(tx, orderId, `cancelled:${orderId}`, "CANCELLED");
      if (updated.status === "CANCELLED" && (order.proposalState ?? "NONE") !== "NONE") {
        await tx.orderProposal.updateMany({ where: { supplierOrderId: orderId, status: "PENDING" }, data: { status: "CANCELLED", decidedAt: new Date(), decidedById: context.actorId } });
        await tx.orderChangeRequest.updateMany({ where: { supplierOrderId: orderId, status: "OPEN" }, data: { status: "CANCELLED", closedAt: new Date() } });
      }
      const result = { orderId, version: updated.version, status: updated.status, paymentStatus: updated.paymentStatus, eventId, ...(cartId ? { cartId } : {}) };
      const { expectedVersion: _version, idempotencyKey: _key, ...command } = input;
      const details = { ...command, ...deliveryExecution, ...bookingRecovery,
        ...(receipt ? { receiptQuantities: receipt.quantities, receiptOccurredAt: appliedAt.toISOString() } : {}) };
      await tx.orderWorkflowEvent.create({ data: { id: eventId, supplierOrderId: orderId, ...context, action: input.action, idempotencyKey: input.idempotencyKey, requestHash, details, result } });
      await tx.auditLog.create({ data: { ...context, action: `order.workflow.${input.action.toLowerCase()}`, entityType: "SupplierOrder", entityId: orderId, after: { ...result, ...details } } });
      await tx.outboxEvent.create({ data: { aggregateType: "SupplierOrder", aggregateId: orderId, eventType: "OrderWorkflowChanged", payload: { ...result, action: input.action, buyerOrganizationId: order.buyerOrganizationId, supplierOrganizationId: order.supplierOrganizationId } } });
      return result;
    }, { timeout: 15000 });
  }

  private unpaid(order: Order) {
    if (order.paymentStatus !== "UNPAID" || order.paymentAllocation) throw new ConflictException("Оплата уже обрабатывается или подтверждена");
  }

  private async document(tx: Prisma.TransactionClient, order: Order, id: string, ownerId: string, kind: "INVOICE" | "PAYMENT_PROOF") {
    const doc = await tx.document.findFirst({ where: { id, ownerOrganizationId: ownerId, supplierOrderId: order.id, kind, status: { in: ["GENERATED", "SIGNED", "AWAITING_SIGNATURE"] }, immutableAt: { not: null }, storageKey: { not: null } } });
    if (!doc || doc.paymentIntentId || doc.refundId || doc.shipmentId || (doc.checkoutId && doc.checkoutId !== order.checkoutId)) throw new ConflictException("Нужен действующий документ этого заказа");
    const asset = await tx.uploadAsset.findFirst({ where: { storageKey: doc.storageKey!, organizationId: ownerId, status: "CLEAN", checksumSha256: doc.checksumSha256 ?? "" } });
    if (!asset || doc.source !== "UPLOADED") throw new ConflictException("Загрузите проверенный файл документа");
    return doc;
  }

  private async apply(tx: Prisma.TransactionClient, order: Order, input: OrderWorkflowCommand, context: SupplierActorContext, now: Date): Promise<Prisma.SupplierOrderUpdateInput> {
    if (input.action === "PROPOSE_PICKUP_DEFECT_REPLACEMENT" || input.action === "DECIDE_PICKUP_DEFECT_REPLACEMENT")
      return pickupDefectReplacement(tx, order, input, context, now, { agreements: this.agreements, compliance: this.compliance });
    if (input.action === "PROPOSE_PICKUP_DEFECT_WAIT" || input.action === "DECIDE_PICKUP_DEFECT_WAIT" || input.action === "SECURE_PICKUP_DEFECT_STOCK") {
      await pickupDefectWait(tx, order, input, context, now);
      return {};
    }
    if (manualReturnActions.includes(input.action)) {
      const proposingReductionAfterExpiry = order.pickupDefectWait?.status === "EXPIRED" && input.action === "PROPOSE_PICKUP_DEFECT_REDUCTION";
      if (order.pickupDefectWait && pickupDefectWaitHoldStatuses.includes(order.pickupDefectWait.status) && !proposingReductionAfterExpiry)
        throw new ConflictException("Сначала урегулируйте открытое предложение по браку при самовывозе.");
      return manualReturn(tx, order, input, context, now);
    }
    const holdEnd = manualInvoiceHoldEnd(order);
    const newInvoice = Boolean(holdEnd);
    if (["ISSUE_INVOICE", "REPORT_TRANSFER", "CONFIRM_TRANSFER"].includes(input.action) &&
        agreedPlatformaPlan(order.agreedProposalSnapshot) && !platformaTestEnabled(order))
      throw new ConflictException("Тестовый график доставки доступен только на тестовой БД.");
    if (["CONFIRM_TRANSFER", "REPORT_TRANSFER", "PROPOSE_PAYMENT_REDUCTION", "DECIDE_PAYMENT_REDUCTION"].includes(input.action) &&
        await tx.orderManualReturn.count({ where: { supplierOrderId: order.id, status: { notIn: closedReturnStatuses } } })) throw new ConflictException("Сначала завершите согласованный возврат.");
    if (input.action === "PAY_PLATFORM_DELIVERY" || input.action === "READY_PLATFORM_DELIVERY") {
      await changePlatformaTrip(tx, order, input.tripNumber, input.action, now);
      return {};
    }
    if (input.action === "PROPOSE_PAID_PART" || input.action === "DECIDE_PAID_PART") {
      const result = await applyPaidPart(tx, order, input, context, now);
      if (result === "STOCK_REVIEW") {
        await this.releaseInvoice(tx, order, now, context.actorId!);
        return { manualReserveReleasedAt: now };
      }
      return {};
    }
    if (input.action === "PROPOSE_PAYMENT_REDUCTION" || input.action === "DECIDE_PAYMENT_REDUCTION") {
      if (agreedSupplierTrips(order.agreedProposalSnapshot).length || agreedPlatformaPlan(order.agreedProposalSnapshot))
        throw new ConflictException("Изменение количества требует отдельного согласования графика доставки.");
      if (holdEnd && (order.manualReserveReleasedAt || now >= holdEnd)) throw new ConflictException("Для изменения суммы требуется сверка позднего перевода.");
      const changes = await paymentReduction(tx, order, input, context);
      if (newInvoice && changes.manualInvoiceDocumentId === null)
        Object.assign(changes, { manualInvoiceDueAt: null, manualReviewUntil: null, manualReserveReleasedAt: null, manualInvoiceCalendar: Prisma.DbNull });
      if (input.action === "DECIDE_PAYMENT_REDUCTION" && input.accepted && "subtotalAmountMinor" in changes) {
        const refreshed = await tx.supplierOrder.findUniqueOrThrow({ where: { id: order.id }, include });
        const summary = manualPaymentSummary(supplierOrderPayableMinor({ ...refreshed, subtotalAmountMinor: new Prisma.Decimal(String(changes.subtotalAmountMinor)) }), refreshed.transferClaims);
        if (summary.remainingAmountMinor === "0") {
          await consumeOrderStock(tx, refreshed);
          return { ...changes, status: "PAID", paymentStatus: "PAID" };
        }
      }
      return changes;
    }
    if (input.action === "OPEN_PAYMENT_DISPUTE") {
      const claim = order.transferClaims.find(claim => claim.id === input.claimId);
      if (!claim || claim.status === "CONFIRMED") throw new ConflictException("Для подтверждённых денег используется отдельная процедура возврата");
      await createPaymentDispute(tx, order, claim, context.actorId, input.reason);
      await tx.orderTransferClaim.update({ where: { id: claim.id }, data: { status: "DISPUTED" } });
      return {};
    }
    if (input.action === "CONFIRM_TRANSFER") {
      if (order.paymentAllocation || !["UNPAID", "PAID"].includes(order.paymentStatus) || (!manualPaymentStatuses.includes(order.status) && !(newInvoice && order.status === "CANCELLED" && order.paymentStatus === "UNPAID"))) throw new ConflictException("Ручной перевод сейчас недоступен");
      const claim = order.transferClaims.find(({ id }) => id === input.claimId);
      if (!claim || claim.status === "CONFIRMED") throw new ConflictException("Заявка на оплату недоступна для подтверждения");
      const received = new Prisma.Decimal(input.receivedAmountMinor ?? claim.amountMinor.toString());
      const before = manualPaymentSummary(supplierOrderPayableMinor(order), order.transferClaims);
      if (!received.gt(0) || !received.isInteger() || BigInt(before.confirmedAmountMinor) + BigInt(received.toString()) > maxMinorAmount) throw new ConflictException("Недопустимая подтверждённая сумма");
      const confirmed = new Prisma.Decimal(before.confirmedAmountMinor).plus(received);
      const paid = confirmed.gte(supplierOrderPayableMinor(order));
      const remaining = order.paymentStatus === "UNPAID" ? unpaidOrderStock(order) : order;
      const allHanded = order.items.length > 0 && order.items.every(item => item.paidPartQuantity?.eq(item.acceptedQuantity));
      const late = Boolean(!allHanded && holdEnd && order.paymentStatus === "UNPAID" && (order.manualReserveReleasedAt || now >= holdEnd || !(await canUseOrderStock(tx, remaining, now))));
      if (paid && order.paymentStatus === "UNPAID" && !late && !allHanded) await consumeOrderStock(tx, remaining);
      if (paid) await tx.orderPaymentReduction.updateMany({ where: { supplierOrderId: order.id, status: "PENDING" },
        data: { status: "SUPERSEDED", decidedAt: new Date() } });
      await tx.orderTransferClaim.update({ where: { id: claim.id }, data: { status: "CONFIRMED", receivedAmountMinor: received, confirmedAt: new Date(), confirmedById: context.actorId, nextCheckAt: null } });
      if (late) {
        if (order.manualReserveReleasedAt) await ensureManualReviewCase(tx, order, context.actorId!);
        else await this.releaseInvoice(tx, order, now);
        return { manualReserveReleasedAt: order.manualReserveReleasedAt ?? now };
      }
      if (paid && order.paymentStatus === "UNPAID") {
        if (newInvoice) await tx.orderPaidPart.updateMany({ where: { supplierOrderId: order.id, status: "PENDING" }, data: { status: "SUPERSEDED", decidedAt: now } });
        return { paymentStatus: "PAID", status: order.items.some(item => item.paidPartQuantity?.gt(0)) ? await refreshFulfillmentStatus(tx, order.id, "PAID") : "PAID" };
      }
      if (newInvoice && order.paymentStatus === "UNPAID") await allocateFirstTrip(tx, order, confirmed, now);
      return {};
    }
    if (input.action === "RECORD_LATE_TRANSFER") {
      if (!holdEnd || (!order.manualReserveReleasedAt && now < holdEnd) || order.paymentAllocation || order.paymentStatus !== "UNPAID" || ![...manualPaymentStatuses, "CANCELLED"].includes(order.status))
        throw new ConflictException("Фиксация позднего поступления доступна после окончания резерва по счёту.");
      if (order.transferClaims.some(claim => claim.status !== "CONFIRMED" || claim.bankReference === input.bankReference))
        throw new ConflictException("Сначала сверьте существующие заявления. Банковская операция не может учитываться повторно.");
      const paidAt = new Date(input.paidAt);
      const known = manualPaymentSummary(supplierOrderPayableMinor(order), order.transferClaims);
      if (paidAt.getTime() > +now + 60000 || BigInt(known.confirmedAmountMinor) + BigInt(input.receivedAmountMinor) > maxMinorAmount)
        throw new ConflictException("Недопустимая сумма или дата поступления.");
      await tx.orderTransferClaim.create({ data: { supplierOrderId: order.id, invoiceDocumentId: order.manualInvoiceDocumentId!, bankReference: input.bankReference,
        currency: order.currency, paidAt, amountMinor: input.receivedAmountMinor, receivedAmountMinor: input.receivedAmountMinor,
        status: "CONFIRMED", confirmedAt: now, confirmedById: context.actorId, comment: "Поступление подтверждено по банковским данным" } });
      if (!order.manualReserveReleasedAt) await this.releaseInvoice(tx, order, now, context.actorId!);
      else await ensureManualReviewCase(tx, order, context.actorId!);
      return { manualReserveReleasedAt: order.manualReserveReleasedAt ?? now };
    }
    if (!["REPORT_TRANSFER", "ISSUE_INVOICE", "RECORD_TRANSFER_CHECK", "REQUEST_PAYMENT_DETAILS"].includes(input.action) || order.paymentStatus !== "PAID") this.unpaid(order);
    if (input.action === "ACCEPT_COMPOSITION") {
      if (order.status !== "PARTIALLY_CONFIRMED") throw new ConflictException("Нет изменений состава для согласования");
      return { status: "CONFIRMED" };
    }
    if (input.action === "ISSUE_INVOICE") {
      const replacementAfterReduction = !order.manualInvoiceDocumentId && order.transferClaims.length > 0 && order.transferClaims.every(claim => claim.status === "CONFIRMED");
      if (!(["CONFIRMED", "AWAITING_PAYMENT"].includes(order.status) || (order.status === "PAID" && replacementAfterReduction)) || (order.transferClaims.length > 0 && !replacementAfterReduction)) throw new ConflictException("Сначала согласуйте состав; заявленный перевод блокирует замену счёта");
      const generated = await tx.document.findFirst({ where: { id: input.documentId, supplierOrderId: order.id, ownerOrganizationId: order.supplierOrganizationId, kind: "INVOICE", source: "GENERATED" }, select: { id: true, source: true } });
      const doc = generated?.source === "GENERATED" ? await this.invoices.confirm(tx, order.id, generated.id, input.previewChecksum, context)
        : await this.document(tx, order, input.documentId, order.supplierOrganizationId, "INVOICE");
      if (!doc.amountMinor?.eq(supplierOrderPayableMinor(order)) || doc.currency !== order.currency) throw new ConflictException("Сумма и валюта счёта должны совпадать с заказом");
      if (order.manualInvoiceDocumentId === doc.id || order.paymentStatus === "PAID") return { manualInvoiceDocumentId: doc.id, status: order.paymentStatus === "PAID" ? order.status : "AWAITING_PAYMENT" };
      if (!(await canUseOrderStock(tx, order, now))) throw new ConflictException("Согласованный товар недоступен. Сначала обновите условия заказа.");
      const { calendar } = await supplierCalendarSnapshot(tx, order.supplierOrganizationId);
      const deadline = supplierInvoiceDeadline(now, calendar);
      const platforma = agreedPlatformaPlan(order.agreedProposalSnapshot);
      if (platforma && platforma.guaranteedUntil <= deadline) throw new ConflictException("Гарантия цены доставки не покрывает срок оплаты счёта.");
      await extendOrderStock(tx, order, deadline);
      return { manualInvoiceDocumentId: doc.id, status: "AWAITING_PAYMENT", manualInvoiceDueAt: deadline,
        manualReviewUntil: null, manualReserveReleasedAt: null, manualInvoiceCalendar: calendar };
    }
    if (input.action === "REPORT_TRANSFER") {
      if (!(manualPaymentStatuses.includes(order.status) || newInvoice && order.status === "CANCELLED" && order.paymentStatus === "UNPAID") || order.paymentAllocation || order.manualInvoiceDocumentId !== input.invoiceDocumentId) throw new ConflictException("Счёт изменился или ещё не выставлен");
      if (new Date(input.paidAt).getTime() > Date.now() + 60000) throw new ConflictException("Дата перевода не может быть в будущем");
      if (input.documentId) {
        const proof = await this.document(tx, order, input.documentId, order.buyerOrganizationId, "PAYMENT_PROOF");
        if (!proof.amountMinor?.eq(input.amountMinor) || proof.currency !== order.currency) throw new ConflictException("Сумма и валюта квитанции должны совпадать с заявленным переводом");
        if (order.transferClaims.some(({ documentId }) => documentId === input.documentId)) throw new ConflictException("Эта квитанция уже приложена");
      }
      const policy = await paymentPolicy(tx, order.supplierOrganizationId);
      const claim = await tx.orderTransferClaim.create({ data: { supplierOrderId: order.id, invoiceDocumentId: input.invoiceDocumentId, documentId: input.documentId ?? null, amountMinor: input.amountMinor, currency: order.currency, paidAt: new Date(input.paidAt), comment: input.comment,
        reportedById: context.actorId, reviewPolicySnapshot: policy.policy ? policy.policy as Prisma.InputJsonValue : Prisma.DbNull } });
      await notifyPaymentReview(tx, order, claim, policy.policy?.primaryUserId ?? null, "REPORTED");
      if (holdEnd && order.paymentStatus === "UNPAID" && !order.items.every(item => item.paidPartQuantity?.eq(item.acceptedQuantity))) {
        if (order.manualReserveReleasedAt || now >= holdEnd || order.status === "CANCELLED") {
          if (order.manualReserveReleasedAt) await ensureManualReviewCase(tx, order, context.actorId!);
          else await this.releaseInvoice(tx, order, now, context.actorId!);
          return { manualReserveReleasedAt: order.manualReserveReleasedAt ?? now };
        }
        if (!order.manualReviewUntil && now < order.manualInvoiceDueAt!) {
          const proposedEnd = supplierReviewDeadline(now, supplierCalendarFieldsSchema.parse(order.manualInvoiceCalendar));
          const reviewUntil = new Date(Math.max(+holdEnd, +proposedEnd));
          await extendOrderStock(tx, order, reviewUntil);
          return { manualReviewUntil: reviewUntil };
        }
      }
      return {};
    }
    if (input.action === "REQUEST_PAYMENT_DETAILS") {
      if (!order.transferClaims.some(claim => claim.status !== "CONFIRMED") || !manualPaymentStatuses.includes(order.status)) throw new ConflictException("Нет заявленного перевода для уточнения");
      await tx.orderTransferClaim.updateMany({ where: { supplierOrderId: order.id, status: "PENDING" }, data: { status: "NEEDS_INFORMATION" } });
      return {};
    }
    if (input.action === "RECORD_TRANSFER_CHECK") {
      const claim = order.transferClaims.find(({ id }) => id === input.claimId);
      const next = new Date(input.nextCheckAt);
      if (!claim || claim.status === "CONFIRMED" || next <= new Date() || next.getTime() > Date.now() + 7 * 86400_000) throw new ConflictException("Укажите следующую проверку в течение ближайших7 дней");
      await tx.orderTransferClaim.update({ where: { id: claim.id }, data: { status: claim.status === "DISPUTED" ? "DISPUTED" : "NOT_RECEIVED", checkedAt: new Date(), nextCheckAt: next,
        reviewStartedAt: next, remindedAt: null, backupNotifiedAt: null } });
      return {};
    }
    if (!["AWAITING_CONFIRMATION", "CONFIRMED", "PARTIALLY_CONFIRMED", "AWAITING_PAYMENT"].includes(order.status) || order.transferClaims.length || await tx.shipment.count({ where: { supplierOrderId: order.id } })) throw new ConflictException("Автоматическая отмена недоступна. Обратитесь в поддержку");
    for (const item of order.items) {
      const reservation = item.reservation;
      if (!reservation || reservation.status !== "ACTIVE") continue;
      if (reservation.externalReservation) throw new ConflictException("Внешний резерв требует отдельного согласования отмены");
      const quantity = reservation.quantity;
      const restore = !reservation.inventoryLot || lotIsUsable(reservation.inventoryLot);
      const balance = await tx.inventoryBalance.updateMany({ where: { id: reservation.inventoryBalanceId, quantityReserved: { gte: quantity } }, data: { quantityReserved: { decrement: quantity }, ...(restore ? { quantityAvailable: { increment: quantity } } : {}), version: { increment: 1 } } });
      if (balance.count !== 1) throw new ConflictException("Резерв изменился; отмена не выполнена");
      const updated = await tx.inventoryBalance.findUniqueOrThrow({ where: { id: reservation.inventoryBalanceId } });
      await tx.inventoryBalance.update({ where: { id: updated.id }, data: { availabilityStatus: updated.quantityAvailable.gt(0) ? "IN_STOCK" : "OUT_OF_STOCK" } });
      if (reservation.inventoryLotId) {
        const lot = await tx.inventoryLot.updateMany({ where: { id: reservation.inventoryLotId, quantityReserved: { gte: quantity } }, data: { quantityReserved: { decrement: quantity }, ...(restore ? { quantityAvailable: { increment: quantity } } : {}), version: { increment: 1 } } });
        if (lot.count !== 1) throw new ConflictException("Резерв партии изменился");
      }
      await tx.inventoryReservation.update({ where: { id: reservation.id }, data: { status: "RELEASED" } });
    }
    await tx.supplierOrderItem.updateMany({ where: { supplierOrderId: order.id }, data: { status: "CANCELLED" } });
    return { status: "CANCELLED", ...(newInvoice ? { manualReserveReleasedAt: order.manualReserveReleasedAt ?? now } : {}) };
  }

  private releaseInvoice(tx: Prisma.TransactionClient, order: Order, now: Date, requesterId?: string) {
    return releaseManualInvoiceHold(tx, order, now, id => this.inventory.releaseReservationInTransaction(tx, id, { actorId: null, organizationId: order.supplierOrganizationId }), requesterId);
  }

  private async receive(tx: Prisma.TransactionClient, order: Order, input: Extract<OrderWorkflowCommand, { action: "RECEIVE_SHIPMENT" }>, context: SupplierActorContext, receivedAt: Date) {
    if ((order.paymentStatus !== "PAID" && order.paymentStatus !== "UNPAID") || ["CANCELLED", "REJECTED", "RETURN_DISPUTE"].includes(order.status)) throw new ConflictException("Получение сейчас недоступно");
    const shipment = await tx.shipment.findFirst({ where: { id: input.shipmentId, supplierOrderId: order.id }, include: { items: true, fulfillmentSteps: true } });
    if (!shipment || !["DISPATCHED", "IN_TRANSIT", "PARTIALLY_DELIVERED"].includes(shipment.status)) throw new ConflictException("Подтвердить можно только отправленную поставку");
    await assertPlatformaHandover(tx, order, shipment);
    if (!shipmentCovered(order, shipment))
      throw new ConflictException("Получение доступно только для согласованной оплаченной части.");
    if (shipment.items.some(item => item.resupplyQuantity?.gt(0))) throw new ConflictException("Недостача передана в допоставку. Подтвердите получение в новой отгрузке; исходная приёмка сохранена.");
    if (new Set(input.items.map(item => item.shipmentItemId)).size !== input.items.length) throw new ConflictException("Позиции получения не должны повторяться");
    const quantities: { orderItemId: string; quantity: string }[] = [];
    for (const received of input.items) {
      const item = shipment.items.find(item => item.id === received.shipmentItemId);
      const quantity = new Prisma.Decimal(received.deliveredQuantity);
      if (!item || quantity.lt(item.deliveredQuantity) || quantity.gt(item.quantity)) throw new ConflictException("Количество должно быть не меньше уже полученного и не больше отправленного");
      if (quantity.gt(item.deliveredQuantity)) quantities.push({ orderItemId: item.supplierOrderItemId, quantity: quantity.minus(item.deliveredQuantity).toFixed() });
      await tx.shipmentItem.update({ where: { id: item.id }, data: { deliveredQuantity: quantity } });
    }
    const items = await tx.shipmentItem.findMany({ where: { shipmentId: shipment.id } });
    if (!items.some(item => item.deliveredQuantity.gt(0))) throw new ConflictException("Укажите полученное количество");
    const full = items.every(item => item.deliveredQuantity.eq(item.quantity));
    if (full) await tx.fulfillmentStep.updateMany({ where: { shipmentId: shipment.id, type: { in: ["DELIVERY", "PICKUP"] }, status: { not: "COMPLETED" } }, data: { status: "COMPLETED", completedAt: new Date() } });
    const pendingSteps = await tx.fulfillmentStep.count({ where: { shipmentId: shipment.id, status: { notIn: ["COMPLETED", "CANCELLED"] } } });
    await tx.shipment.update({ where: { id: shipment.id }, data: { status: full && !pendingSteps ? "DELIVERED" : "PARTIALLY_DELIVERED", deliveredAt: full ? new Date() : undefined, version: { increment: 1 } } });
    if (quantities.length) await recordAgentFirstReceipt(tx, order.supplierOrganizationId, order.id, context, receivedAt);
    return { changes: { status: await refreshFulfillmentStatus(tx, order.id) }, quantities };
  }
}
