import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { transferCorrectionSchema, unagreedClosedReturnStatuses, type TransferCorrection, type TransferCorrectionCommand, type OrderWorkflowResult } from "@marketplace/schemas";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { environment } from "../../platform/config/environment";
import { hasMfaAuthentication, MFA_PROTECTED_ACTION_MESSAGE } from "../../platform/security/mfa-policy";
import { PlatformAuthorityPolicy, type AuthorityActorContext } from "../access-control/platform-authority.policy";
import { EdsSignatureVerificationService } from "../agreements/eds-signature-verification.service";
import { testWaybillEnabled } from "../documents/shipment-waybill.rules";
import { lockInventoryBalances } from "../inventory/lot-eligibility";
import { manualPaymentSummary, maxMinorAmount } from "./manual-payment-rules";
import { supplierOrderPayableMinor } from "./order-proposal-payment";
import { handedAmounts, restoreUnshipped } from "./transfer-correction-stock";
import { canUseOrderStock, consumeOrderStock, unpaidOrderStock } from "./manual-order-stock";
import { manualInvoiceHoldEnd } from "../inventory/manual-invoice-reservation";
import { refreshFulfillmentStatus } from "../logistics/order-fulfillment-state";
import { agreedSupplierTrips } from "./supplier-delivery-trips";
import { agreedPlatformaPlan } from "./platforma-delivery-trips";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
const conflict = (message: string): never => { throw new ConflictException(message); };
type Tx = Prisma.TransactionClient;
type Actor = AuthorityActorContext;
type Command = TransferCorrectionCommand;

async function requireRole(tx: Tx, actor: Actor, permissions: string[]) {
  const { actorId: userId, organizationId } = actor;
  const membership = await tx.organizationMembership.findFirst({ where: {
    userId, organizationId, status: "ACTIVE", user: { status: "ACTIVE" }, organization: { status: "ACTIVE" },
    AND: permissions.map(code => ({ roles: { some: { role: { organizationId, permissions: { some: { permission: { code } } } } } } })),
  }, select: { id: true } });
  if (!membership) throw new ForbiddenException("Нет полномочий для исправления перевода");
}

async function proof(tx: Tx, id: string, ownerOrganizationId: string, supplierOrderId: string) {
  const doc = await tx.document.findFirst({ where: { id, ownerOrganizationId, supplierOrderId,
    kind: "OTHER", source: "UPLOADED", format: "PDF", status: "GENERATED", immutableAt: { not: null },
    nextVersions: { none: {} }, shipmentId: null, refundId: null, paymentIntentId: null } });
  if (!doc?.checksumSha256 || !doc.storageKey || !await tx.uploadAsset.findFirst({ where: {
    organizationId: ownerOrganizationId, checksumSha256: doc.checksumSha256, storageKey: doc.storageKey, status: "CLEAN",
  } })) throw new ConflictException("Приложите проверенный PDF по этому заказу");
  return doc.checksumSha256;
}

const permissions = {
  REQUEST_CORRECTION: ["order.confirm", "payment.transfer.confirm", "document.upload"],
  SIGN_CORRECTION: ["order.confirm", "payment.transfer.confirm", "document.sign"],
  RESPOND_CORRECTION: ["order.approve"],
  REVIEW_CORRECTION: ["order.confirm", "payment.reconcile", "document.view"],
  RESOLVE_CORRECTION: ["order.confirm", "payment.reconcile", "document.view"],
};
const notices: Record<TransferCorrection["status"], string> = {
  SIGNATURE: "Проверяем оплату. Нужна подпись поставщика. Повторно платить не нужно.",
  REVIEW: "Исправление ожидает проверки Market. Повторно платить не нужно.",
  CLINIC: "Клинике нужно проверить сумму и ответить на обращение.",
  DISPUTED: "Клиника оспорила сумму. Дождитесь решения оператора.",
  APPLIED: "Сумма перевода исправлена. Проверьте расчёт в заказе.",
  REJECTED: "Исправление отклонено. Прежняя оплата сохранена.",
};

@Injectable()
export class TransferCorrectionService {
  constructor(private readonly db: PrismaService, private readonly authority: PlatformAuthorityPolicy,
    private readonly verifier: EdsSignatureVerificationService) {}

  async execute(orderId: string, input: Command, actor: Actor, methods: string[]) {
    const { actorId, organizationId } = actor;
    if (!actorId || !organizationId) throw new ForbiddenException();
    const operator = input.action === "REVIEW_CORRECTION" || input.action === "RESOLVE_CORRECTION";
    const buyer = input.action === "RESPOND_CORRECTION";
    if (operator) await this.authority.assertPlatformOperator(actor);
    if (environment().JWT_REQUIRE_MFA && (operator || input.action === "SIGN_CORRECTION") &&
        !(operator && methods.includes("operator_password")) && !hasMfaAuthentication(methods))
      throw new ForbiddenException(MFA_PROTECTED_ACTION_MESSAGE);
    const rights = permissions[input.action];
    await requireRole(this.db, actor, rights);
    const scope = { id: orderId, ...(operator ? { supplierOrganizationId: { not: organizationId }, buyerOrganizationId: { not: organizationId } }
      : buyer ? { buyerOrganizationId: organizationId } : { supplierOrganizationId: organizationId }) };
    const target = await this.db.supplierOrder.findFirst({ where: scope, select: { commerceDataset: true, supplier: { select: { bin: true } } } });
    if (!target) throw new NotFoundException("Заказ не найден");
    const key = { supplierOrderId: orderId, organizationId, idempotencyKey: input.idempotencyKey };
    const requestHash = hash(JSON.stringify(input));
    const replay = async (tx: Tx) => {
      const previous = await tx.orderWorkflowEvent.findUnique({ where: { supplierOrderId_organizationId_idempotencyKey: key } });
      if (previous && (previous.requestHash !== requestHash || previous.actorId !== actorId || previous.action !== input.action))
        conflict("Ключ повтора уже использован");
      return previous?.result as OrderWorkflowResult | undefined;
    };
    let signature: Prisma.InputJsonValue | undefined;
    if (input.action === "SIGN_CORRECTION") {
      const saved = await replay(this.db);
      if (saved) return saved;
      const record = await this.db.transferCorrection.findFirst({ where: { id: input.correctionId, supplierOrderId: orderId } });
      const current = record && transferCorrectionSchema.parse(record.payload);
      if (!current || current.status !== "SIGNATURE" || current.checksum !== input.checksum) conflict("Проверьте версию исправления");
      if (input.testOnly) {
        if (!testWaybillEnabled(target) || input.signedContainerBase64) throw new ForbiddenException("Тестовая подпись недоступна");
        signature = { method: "MOCK", actorId, checksum: input.checksum };
      } else {
        if (!input.signedContainerBase64 || !target.supplier.bin) throw new ForbiddenException("Требуется ЭЦП поставщика");
        const verification = await this.verifier.verifyDetachedCms({ signatureId: input.correctionId, dataChecksumSha256: input.checksum,
          signedContainerBase64: input.signedContainerBase64, externalSessionId: input.correctionId, expectedSubjectBin: target.supplier.bin });
        signature = json({ method: "EDS", actorId, verification, cms: input.signedContainerBase64 });
      }
    }

    return this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "SupplierOrder" WHERE id = ${orderId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "OrganizationMembership" WHERE "userId" = ${actorId}::uuid AND "organizationId" = ${organizationId}::uuid FOR SHARE`;
      await requireRole(tx, actor, rights);
      if (operator && !await tx.organizationCapability.findFirst({ where: { organizationId, capability: "MARKETPLACE_OPERATOR" } })) throw new ForbiddenException();
      const saved = await replay(tx);
      if (saved) return saved;
      const include = { items: { include: { reservation: { include: { inventoryLot: true, externalReservation: true } } } },
        transferClaims: true, paymentAllocation: true, pickupDefectWait: true, shipments: { include: { items: true } }, supplier: { select: { bin: true } } } as const;
      let order = await tx.supplierOrder.findFirstOrThrow({ where: scope, include });
      if (order.version !== input.expectedVersion || order.supplier.bin !== target.supplier.bin)
        conflict("Заказ изменился. Проверьте условия повторно");
      if (order.paymentAllocation || !order.manualInvoiceDocumentId || !["UNPAID","PAID"].includes(order.paymentStatus) ||
          ["CANCELLED","REJECTED","RETURN_DISPUTE"].includes(order.status) || order.pickupDefectWait ||
          order.shipments.some(s => s.status === "RETURNED") || order.transferClaims.some(c => c.status !== "CONFIRMED") ||
          await tx.orderManualReturn.count({ where: { supplierOrderId: orderId, status: { notIn: unagreedClosedReturnStatuses } } }))
        conflict("Исправление доступно для сверенного перевода без пересечения с возвратом");
      if (input.action === "REQUEST_CORRECTION" && (order.transferCorrectionId || agreedSupplierTrips(order.agreedProposalSnapshot).length > 1 || agreedPlatformaPlan(order.agreedProposalSnapshot)))
        conflict("Сначала завершите открытую сверку или согласуйте график отдельных доставок");
      const now = new Date();
      const record = order.transferCorrectionId ? await tx.transferCorrection.findFirstOrThrow({ where: { id: order.transferCorrectionId, supplierOrderId: orderId } }) : null;
      const previous = record && transferCorrectionSchema.parse(record.payload);
      if (input.action !== "REQUEST_CORRECTION" && (!previous || input.correctionId !== previous.id)) conflict("Обращение уже изменилось");
      const claim = order.transferClaims.find(c => c.id === (input.action === "REQUEST_CORRECTION" ? input.claimId : previous?.claimId));
      if (!claim || claim.invoiceDocumentId !== order.manualInvoiceDocumentId) throw new ConflictException("Выберите подтверждённый перевод этого счёта");
      const prior = (claim.correctedAmountMinor ?? claim.receivedAmountMinor ?? claim.amountMinor).toFixed(0);
      const actualMinor = input.action === "REQUEST_CORRECTION" ? input.actualMinor : previous!.actualMinor;
      const total = supplierOrderPayableMinor(order);
      const paid = BigInt(manualPaymentSummary(total, order.transferClaims).confirmedAmountMinor) - BigInt(prior) + BigInt(actualMinor);
      if (prior === actualMinor || paid > maxMinorAmount) conflict("Проверьте фактическую сумму перевода");
      const { handed, amounts } = handedAmounts(order, order.shipments, paid);
      let state: TransferCorrection;
      if (input.action === "REQUEST_CORRECTION") {
        const proofHash = await proof(tx, input.proofId, organizationId, orderId);
        const id = randomUUID();
        const statement = JSON.stringify({ purpose: "P12", id, orderId, version: order.version, organizationId, invoiceId: claim.invoiceDocumentId,
          claimId: claim.id, actualMinor, previousMinor: prior, currency: order.currency, reason: input.reason, proofId: input.proofId,
          proofHash, ...amounts, lines: [...handed].map(([key, qty]) => [key, qty.toString()]).sort() });
        const ticket = await tx.supportTicket.create({ data: { number: "P12-" + id, organizationId, requesterId: actorId, category: "PAYMENT_REVIEW",
          priority: "HIGH", subject: "Исправление перевода по заказу " + order.orderNumber, description: input.reason } });
        await tx.supportLink.create({ data: { ticketId: ticket.id, entityType: "SupplierOrder", entityId: orderId, label: order.orderNumber } });
        await tx.outboxEvent.create({ data: { aggregateType:"SupportTicket", aggregateId:ticket.id, eventType:"SupportTicketCreated",
          payload:{ticketId:ticket.id, orderId, buyerOrganizationId:order.buyerOrganizationId, supplierOrganizationId:organizationId, priority:"HIGH"} } });
        state = { id, ticketId: ticket.id, status: "SIGNATURE", reason: input.reason, claimId: claim.id, actualMinor, previousMinor: prior,
          proofId: input.proofId, statement, checksum: hash(statement), ...amounts };
        await tx.transferCorrection.create({ data: { id, supplierOrderId: orderId, payload: json(state) } });
      } else {
        state = previous!;
        if (state.previousMinor !== prior || state.handedMinor !== amounts.handedMinor || state.debtMinor !== amounts.debtMinor ||
          state.unshippedMinor !== amounts.unshippedMinor || state.checksum !== hash(state.statement)) conflict("Основание изменилось");
        if (operator && (actorId === claim.confirmedById || actorId === (record?.signature as {actorId?:string} | null)?.actorId ||
          await tx.organizationMembership.count({ where: { userId: actorId, organizationId: { in: [order.supplierOrganizationId,order.buyerOrganizationId] }, status: "ACTIVE" } })))
          throw new ForbiddenException("Нужна независимая проверка Market");
        if (input.action === "SIGN_CORRECTION" && state.status === "SIGNATURE" && input.checksum === state.checksum && signature) {
          state.status = "REVIEW";
          state.testSignature = !!input.testOnly;
        } else if (input.action === "REVIEW_CORRECTION" && ["SIGNATURE","REVIEW"].includes(state.status) && (!input.approve || state.status === "REVIEW")) {
          state.reviewerReason = input.reason;
          state.status = !input.approve ? "REJECTED" : handed.size ? "CLINIC" : "APPLIED";
        } else if (input.action === "RESPOND_CORRECTION" && state.status === "CLINIC") {
          if (input.proofId) {
            await proof(tx, input.proofId, organizationId, orderId);
            state.clinicProofId = input.proofId;
          }
          state.clinicReason = input.reason;
          state.status = input.agree ? "APPLIED" : "DISPUTED";
        } else if (input.action === "RESOLVE_CORRECTION" && state.status === "DISPUTED") {
          state.resolution = input.reason;
          state.status = input.approve ? "APPLIED" : "REJECTED";
        } else conflict("Действие недоступно на текущем этапе");
        await tx.transferCorrection.update({ where: { id: state.id }, data: { payload: json(state), signature } });
      }

      const done = ["APPLIED","REJECTED"].includes(state.status);
      const changes: Prisma.SupplierOrderUpdateInput = { transferCorrectionId: done ? null : state.id, version: { increment: 1 } };
      if (state.status === "APPLIED") {
        const signed = record?.signature as {actorId?:string; method?:string} | null;
        if (!signed?.actorId || (signed.method !== "EDS" && !(signed.method === "MOCK" && testWaybillEnabled(order)))) throw new ForbiddenException("Нужна подпись поставщика");
        await requireRole(tx, { actorId: signed.actorId, organizationId: order.supplierOrganizationId }, permissions.SIGN_CORRECTION);
        if (await proof(tx,state.proofId,order.supplierOrganizationId,orderId) !== JSON.parse(state.statement).proofHash) conflict("Документ изменён");
        await tx.orderTransferClaim.update({ where: { id: claim.id }, data: { correctedAmountMinor: actualMinor } });
        if (paid < BigInt(total) || order.paymentStatus === "UNPAID") {
          await lockInventoryBalances(tx, order.items.flatMap(item => item.reservation ? [item.reservation.inventoryBalanceId] : []));
          order = await tx.supplierOrder.findUniqueOrThrow({ where: { id: orderId }, include });
          if (paid < BigInt(total)) {
            changes.manualReserveReleasedAt = await restoreUnshipped(tx, order, handed, now);
            changes.paymentStatus = "UNPAID";
            changes.status = handed.size ? await refreshFulfillmentStatus(tx, orderId, "UNPAID") : "AWAITING_PAYMENT";
          } else {
            const remaining = unpaidOrderStock(order);
            const allSent = remaining.items.every(item => item.acceptedQuantity.isZero());
            const end = manualInvoiceHoldEnd(order);
            if (allSent || (!order.manualReserveReleasedAt && end && end > now && await canUseOrderStock(tx, remaining, now))) {
              if (!allSent) await consumeOrderStock(tx, remaining);
              changes.paymentStatus = "PAID";
              changes.status = await refreshFulfillmentStatus(tx, orderId, "PAID");
            } else {
              changes.manualReserveReleasedAt = await restoreUnshipped(tx, order, handed, now, true);
              if (!handed.size) changes.status = "AWAITING_PAYMENT";
            }
          }
        }
      }
      if (done) await tx.supportTicket.update({ where: { id: state.ticketId }, data: { status: "RESOLVED", resolvedAt: now, version: { increment: 1 } } });
      const updated = await tx.supplierOrder.update({ where: { id: orderId }, data: changes });
      const eventId = randomUUID();
      const result = { orderId, version: updated.version, status: updated.status, paymentStatus: updated.paymentStatus, eventId };
      const details = { correctionId: state.id, claimId: state.claimId, previousMinor: prior, actualMinor, outcome: state.status, checksum: state.checksum,
        reason: "reason" in input ? input.reason : state.reason, ...amounts };
      await tx.orderWorkflowEvent.create({ data: { ...key, id: eventId, actorId, action: input.action, requestHash, details, result } });
      await tx.auditLog.create({ data: { ...actor, action: "order.workflow." + input.action.toLowerCase(), entityType: "SupplierOrder", entityId: orderId, after: { ...details, ...result } } });
      await tx.outboxEvent.create({ data: { aggregateType:"SupplierOrder",aggregateId:orderId,eventType:"OrderWorkflowChanged",
        payload:{ ...result, action: input.action, buyerOrganizationId: order.buyerOrganizationId, supplierOrganizationId: order.supplierOrganizationId } } });
      await tx.notification.createMany({ data: [order.supplierOrganizationId, order.buyerOrganizationId].map(recipientOrganizationId => ({
        recipientOrganizationId, eventType: "TransferCorrectionChanged", channel: "IN_APP" as const, aggregateType:"SupplierOrder",aggregateId:orderId,
        idempotencyKey: "p12:"+eventId+":"+recipientOrganizationId, subject: "Проверка оплаты заказа " + order.orderNumber,
        body: notices[state.status], payload: { orderId } })) });
      return result;
    }, { timeout: 15000 });
  }
}
