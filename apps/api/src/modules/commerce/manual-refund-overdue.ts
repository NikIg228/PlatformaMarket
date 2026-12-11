import type { OrderManualReturn, Prisma, SupplierOrder } from "@prisma/client";
import { operatorAudience } from "../support/conversation-review";

export const manualRefundAwaitingProof = ["AGREED", "GOODS_RECEIVED"];
const eventType = "ManualRefundOverdue";
type RefundOrder = Pick<SupplierOrder, "id" | "orderNumber" | "checkoutId" | "buyerOrganizationId" | "supplierOrganizationId">;

/** Caller holds the same supplier-order lock used for registering the proof. */
export async function escalateManualRefund(tx: Prisma.TransactionClient, order: RefundOrder, refund: OrderManualReturn, now: Date) {
  const { refundDueAt: dueAt, refundEscalatedAt, refundSentAt } = refund;
  if (!dueAt || now <= dueAt || refundEscalatedAt || refundSentAt || !manualRefundAwaitingProof.includes(refund.status)) return;
  await tx.orderManualReturn.update({ where: { id: refund.id }, data: { refundEscalatedAt: now } });
  const subject = `Просрочена отправка возврата по заказу ${order.orderNumber}`;
  const description = "К установленному сроку в Market не зарегистрирована квитанция возврата. Проверьте отправку с поставщиком.";
  const checkout = await tx.checkout.findUniqueOrThrow({ where: { id: order.checkoutId }, select: { cart: { select: { createdById: true } } } });
  const requester = checkout.cart.createdById;
  const ticket = await tx.supportTicket.create({ data: { number: `MANUAL-REFUND-DUE-${refund.id}`,
    organizationId: requester ? order.buyerOrganizationId : order.supplierOrganizationId, requesterId: requester ?? refund.requestedById,
    category: "MANUAL_REFUND_OVERDUE", priority: "HIGH", subject, description, createdAt: now } });
  await tx.supportLink.create({ data: { ticketId: ticket.id, entityType: "SupplierOrder", entityId: order.id, label: order.orderNumber } });
  const details = { orderId: order.id, returnId: refund.id, dueAt: dueAt.toISOString() };
  await tx.outboxEvent.create({ data: { aggregateType: "SupportTicket", aggregateId: ticket.id, eventType: "SupportTicketCreated",
    payload: { ...details, ticketId: ticket.id, ...await operatorAudience(tx) } } });
  const recipients = new Set([order.buyerOrganizationId, order.supplierOrganizationId]);
  await tx.notification.createMany({ data: [...recipients].map(recipientOrganizationId => ({
    recipientOrganizationId, eventType, channel: "IN_APP", priority: "HIGH", subject, body: description,
    aggregateType: "SupplierOrder", aggregateId: order.id, scheduledAt: now, payload: details,
    idempotencyKey: `manual-refund-overdue:${refund.id}:${recipientOrganizationId}`,
  })) });
  await tx.auditLog.create({ data: { actorId: null, organizationId: order.supplierOrganizationId, action: "order.manual_refund.overdue",
    entityType: "SupplierOrder", entityId: order.id, after: { ...details, ticketId: ticket.id } } });
}
