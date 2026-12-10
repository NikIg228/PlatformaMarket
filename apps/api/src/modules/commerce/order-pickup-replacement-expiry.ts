import type { PickupDefectWait, Prisma, SupplierOrder } from "@prisma/client";
import { pickupDefectReplacementSchema } from "@marketplace/schemas";

export const pickupReplacementExpiredEvent = "PickupDefectReplacementExpired";
type OrderParties = Pick<SupplierOrder, "id" | "orderNumber" | "buyerOrganizationId" | "supplierOrganizationId" | "paymentStatus">;

/** Called under the order lock shared by the timer, consent and handoff. */
export async function expirePickupReplacement(tx: Prisma.TransactionClient, order: OrderParties, proposal: PickupDefectWait, now: Date) {
  const { replacementDeadlineAt: deadline, replacementRevision: revision, replacementPublishedById: requesterId } = proposal;
  if (order.paymentStatus !== "PAID" || proposal.status !== "PROPOSED" || !deadline || deadline > now || !revision || !requesterId) return;
  const replacement = pickupDefectReplacementSchema.parse(proposal.replacement);
  await tx.pickupDefectWait.update({ where: { supplierOrderId: order.id }, data: { status: "EXPIRED" } });
  await tx.supplierOrder.update({ where: { id: order.id }, data: { version: { increment: 1 } } });

  const subject = `Истекло предложение о замене · ${order.orderNumber}`;
  const ticket = await tx.supportTicket.create({ data: {
    number: `PICKUP-REPLACEMENT-${order.id}-${revision}`, organizationId: order.supplierOrganizationId, requesterId,
    category: "PICKUP_REPLACEMENT_EXPIRED", priority: "HIGH", subject, createdAt: now,
    description: `Клиника не ответила на предложение о замене (версия ${revision}). Выдача приостановлена, оплата сохранена. Свяжитесь со сторонами, чтобы они согласовали дальнейшие действия.`,
  } });
  await tx.supportLink.create({ data: { ticketId: ticket.id, entityType: "SupplierOrder", entityId: order.id, label: order.orderNumber } });
  const operators = await tx.organizationCapability.findMany({ where: { capability: "MARKETPLACE_OPERATOR" }, select: { organizationId: true } });
  await tx.outboxEvent.create({ data: { aggregateType: "SupportTicket", aggregateId: ticket.id, eventType: "SupportTicketCreated",
    payload: { ticketId: ticket.id, orderId: order.id, ...Object.fromEntries(operators.map(({ organizationId }, index) => [`support${index}OrganizationId`, organizationId])) },
  } });
  await tx.notification.createMany({ data: [...new Set([order.buyerOrganizationId, order.supplierOrganizationId])].map(recipientOrganizationId => ({
    recipientOrganizationId, eventType: pickupReplacementExpiredEvent, channel: "IN_APP", priority: "HIGH", subject,
    body: "Срок ответа истёк. Оплата сохранена, выдача приостановлена. Market подключился к решению.",
    aggregateType: "SupplierOrder", aggregateId: order.id, scheduledAt: now,
    idempotencyKey: `pickup-replacement-expired:${order.id}:${revision}:${recipientOrganizationId}`,
    payload: { orderId: order.id, revision },
  })) });
  await tx.auditLog.create({ data: { actorId: null, organizationId: order.supplierOrganizationId,
    action: "order.pickup_replacement.expired", entityType: "SupplierOrder", entityId: order.id,
    after: { ticketId: ticket.id, revision, deadlineAt: deadline.toISOString(), expiredAt: now.toISOString(),
      originalOrderItemId: proposal.orderItemId, quantity: proposal.quantity.toString(), reason: proposal.reason,
      originalReadyAt: proposal.originalReadyAt.toISOString(), proposedReadyAt: proposal.proposedReadyAt.toISOString(), replacement },
  } });
}
