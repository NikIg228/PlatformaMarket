import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { BackgroundQueueService } from "../../platform/jobs/background-queue.service";
import { proposalReminderDue } from "./order-proposal-rules";
import { expirePickupReplacement } from "./order-pickup-replacement-expiry";
import { escalateManualRefund, manualRefundAwaitingProof } from "./manual-refund-overdue";

@Injectable()
export class OrderProposalTimersService implements OnModuleInit {
  private running = false;
  private afterId: string | null = null;
  private afterReplacementId: string | null = null;
  private readonly logger = new Logger(OrderProposalTimersService.name);
  constructor(private readonly prisma: PrismaService, private readonly queue: BackgroundQueueService) {}
  onModuleInit() { this.queue.register("orders.proposals", async () => this.tick()); }
  @Cron("0 * * * * *")
  async scheduledTick() {
    if (!await this.queue.enqueue("orders.proposals", {}, { jobId: `orders-proposals-${Math.floor(Date.now() / 60000)}` })) await this.tick();
  }
  async tick(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      const refunds = await this.prisma.orderManualReturn.findMany({ where: { status: { in: manualRefundAwaitingProof },
        refundDueAt: { lt: now }, refundEscalatedAt: null, refundSentAt: null },
        orderBy: [{ refundDueAt: "asc" }, { id: "asc" }], take: 100, select: { id: true, supplierOrderId: true } });
      for (const refund of refunds) {
        try { await this.processManualRefund(refund.supplierOrderId, refund.id, now); }
        catch (error) { this.logger.error(`Manual refund timer failed: ${error instanceof Error ? error.name : "Error"}`); }
      }
      const dueReplacements = () => this.prisma.pickupDefectWait.findMany({ where: { status: "PROPOSED", replacementDeadlineAt: { lte: now },
        ...(this.afterReplacementId ? { supplierOrderId: { gt: this.afterReplacementId } } : {}) },
        orderBy: { supplierOrderId: "asc" }, take: 100, select: { supplierOrderId: true } });
      let replacements = await dueReplacements();
      if (!replacements.length && this.afterReplacementId) { this.afterReplacementId = null; replacements = await dueReplacements(); }
      for (const { supplierOrderId } of replacements) {
        try { await this.processPickupReplacement(supplierOrderId, now); }
        catch (error) { this.logger.error(`Pickup replacement timer failed: ${error instanceof Error ? error.name : "Error"}`); }
        this.afterReplacementId = supplierOrderId;
      }
      const batch = () => this.prisma.orderProposal.findMany({ where: { status: "PENDING", ...(this.afterId ? { id: { gt: this.afterId } } : {}) }, orderBy: { id: "asc" }, take: 100, select: { id: true, supplierOrderId: true } });
      let proposals = await batch();
      if (!proposals.length && this.afterId) { this.afterId = null; proposals = await batch(); }
      for (const proposal of proposals) {
        try { await this.processOrder(proposal.supplierOrderId, now); }
        catch (error) { this.logger.error(`Proposal timer failed: ${error instanceof Error ? error.name : "Error"}`); }
        this.afterId = proposal.id;
      }
    } finally { this.running = false; }
  }
  async processManualRefund(orderId: string, refundId: string, now: Date) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "SupplierOrder" WHERE id = ${orderId}::uuid FOR UPDATE`;
      const refund = await tx.orderManualReturn.findFirst({ where: { id: refundId, supplierOrderId: orderId },
        include: { supplierOrder: { select: { id: true, orderNumber: true, checkoutId: true, buyerOrganizationId: true, supplierOrganizationId: true } } } });
      if (refund) await escalateManualRefund(tx, refund.supplierOrder, refund, now);
    });
  }
  async processPickupReplacement(orderId: string, now: Date) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "SupplierOrder" WHERE id = ${orderId}::uuid FOR UPDATE`;
      const order = await tx.supplierOrder.findUnique({ where: { id: orderId }, include: { pickupDefectWait: true } });
      if (order?.pickupDefectWait && !["CANCELLED", "REJECTED", "DELIVERED"].includes(order.status))
        await expirePickupReplacement(tx, order, order.pickupDefectWait, now);
    });
  }
  async processOrder(orderId: string, now = new Date()) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "SupplierOrder" WHERE id = ${orderId}::uuid FOR UPDATE`;
      const order = await tx.supplierOrder.findUnique({ where: { id: orderId } });
      if (!order || order.proposalState !== "PENDING" || order.paymentStatus !== "UNPAID" || ["CANCELLED", "REJECTED"].includes(order.status)) return;
      const proposal = await tx.orderProposal.findFirst({ where: { supplierOrderId: orderId, status: "PENDING" } });
      if (!proposal) return;
      const expired = now >= proposal.expiresAt;
      if (!expired && !proposalReminderDue(proposal, now)) return;
      if (expired) {
        await tx.orderProposal.update({ where: { id: proposal.id }, data: { status: "EXPIRED", decidedAt: now } });
        await tx.supplierOrder.update({ where: { id: orderId }, data: { proposalState: "REVIEW_REQUIRED", version: { increment: 1 } } });
      } else await tx.orderProposal.update({ where: { id: proposal.id }, data: { remindedAt: now } });
      const eventType = expired ? "OrderProposalExpired" : "OrderProposalReminder";
      await tx.notification.upsert({ where: { idempotencyKey: `proposal:${proposal.id}:${eventType}` }, update: {}, create: {
        recipientOrganizationId: expired ? order.supplierOrganizationId : order.buyerOrganizationId, eventType, channel: "IN_APP",
        subject: expired ? `Предложение по заказу ${order.orderNumber} истекло` : `Предложение по заказу ${order.orderNumber} ожидает ответа`,
        body: expired ? "Проверьте условия и опубликуйте новую версию. Заказ не отменён." : "Проверьте полный состав и стоимость. Молчание не означает согласие.",
        aggregateType: "SupplierOrder", aggregateId: order.id, idempotencyKey: `proposal:${proposal.id}:${eventType}`, scheduledAt: now,
        payload: { orderId, proposalId: proposal.id } } });
      await tx.auditLog.create({ data: { actorId: null, organizationId: order.supplierOrganizationId, action: expired ? "order.proposal.expired" : "order.proposal.reminded", entityType: "SupplierOrder", entityId: orderId, after: { proposalId: proposal.id, evaluatedAt: now.toISOString() } } });
      await tx.outboxEvent.create({ data: { aggregateType: "SupplierOrder", aggregateId: orderId, eventType,
        payload: { orderId, proposalId: proposal.id, supplierOrganizationId: order.supplierOrganizationId, buyerOrganizationId: order.buyerOrganizationId } } });
    });
  }
}
