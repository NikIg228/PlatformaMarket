import type { Prisma } from "@prisma/client";

export type ManualInvoiceWindow = {
  manualInvoiceDocumentId?: string | null;
  manualInvoiceDueAt?: Date | null;
  manualReviewUntil?: Date | null;
  manualReserveReleasedAt?: Date | null;
};

export function manualInvoiceHoldEnd(order: ManualInvoiceWindow) {
  return order.manualInvoiceDocumentId && order.manualInvoiceDueAt
    ? order.manualReviewUntil ?? order.manualInvoiceDueAt : null;
}

type InvoiceOrder = ManualInvoiceWindow & {
  id: string; orderNumber: string; buyerOrganizationId: string; supplierOrganizationId: string;
  items: Array<{ reservation: { id: string; status: string } | null }>;
  transferClaims: Array<{ id: string; reportedById: string | null; supportTicketId: string | null }>;
};

/** The caller owns the order lock and has locked the order's inventory balances. */
export async function releaseManualInvoiceHold(tx: Prisma.TransactionClient, order: InvoiceOrder, now: Date,
  release: (id: string) => Promise<unknown>, requesterId?: string) {
  if (order.manualReserveReleasedAt) return;
  await tx.orderPaidPart.updateMany({ where: { supplierOrderId: order.id, status: "PENDING" }, data: { status: "STOCK_REVIEW", decidedAt: now } });
  for (const { reservation } of order.items) {
    if (reservation?.status !== "ACTIVE") continue;
    await release(reservation.id);
    await tx.inventoryReservation.update({ where: { id: reservation.id }, data: { status: "EXPIRED" } });
  }
  await tx.auditLog.create({ data: { actorId: null, organizationId: order.supplierOrganizationId, action: "order.invoice.reservation_released",
    entityType: "SupplierOrder", entityId: order.id, after: { invoiceDocumentId: order.manualInvoiceDocumentId, releasedAt: now.toISOString() } } });
  await ensureManualReviewCase(tx, order, requesterId);
  await tx.notification.createMany({ skipDuplicates: true, data: [order.buyerOrganizationId, order.supplierOrganizationId].map(recipientOrganizationId => ({
    recipientOrganizationId, eventType: "ManualInvoiceReservationReleased", channel: "IN_APP", aggregateType: "SupplierOrder", aggregateId: order.id,
    idempotencyKey: `invoice-hold-release:${order.manualInvoiceDocumentId}:${recipientOrganizationId}`,
    subject: `Резерв освобождён · ${order.orderNumber}`,
    body: "Если перевод уже отправлен, дождитесь сверки. Счёт сохранён в заказе.", payload: { orderId: order.id },
  })) });
  await tx.outboxEvent.create({ data: { aggregateType: "SupplierOrder", aggregateId: order.id, eventType: "ManualInvoiceReservationReleased",
    payload: { orderId: order.id, buyerOrganizationId: order.buyerOrganizationId, supplierOrganizationId: order.supplierOrganizationId, reason: "MANUAL_INVOICE_RESERVATION_RELEASED" } } });
}

export async function ensureManualReviewCase(tx: Prisma.TransactionClient, order: InvoiceOrder, requesterId?: string) {
  const claim = order.transferClaims.find(claim => claim.reportedById);
  const actor = claim?.reportedById ?? requesterId;
  if (!actor) return;
  // Reuse a case already opened by one of the parties for this transfer.
  const existing = order.transferClaims.find(claim => claim.supportTicketId)?.supportTicketId;
  let ticketId = existing;
  if (!ticketId) {
    const number = `P1-${order.id}`;
    const ticket = await tx.supportTicket.findUnique({ where: { number }, select: { id: true } });
    ticketId = ticket?.id;
    if (!ticketId) {
      const created = await tx.supportTicket.create({ data: { number, organizationId: order.buyerOrganizationId, requesterId: actor,
        subject: `Сверка перевода по заказу ${order.orderNumber}`, description: "Резерв освобождён. Проверьте поступление и согласуйте исполнение или возврат.",
        category: "PAYMENT_REVIEW", priority: "HIGH" } });
      ticketId = created.id;
      await tx.supportLink.create({ data: { ticketId, entityType: "SupplierOrder", entityId: order.id, label: order.orderNumber } });
      await tx.outboxEvent.create({ data: { aggregateType: "SupportTicket", aggregateId: ticketId, eventType: "SupportTicketCreated",
        payload: { ticketId, orderId: order.id, buyerOrganizationId: order.buyerOrganizationId, supplierOrganizationId: order.supplierOrganizationId, priority: "HIGH" } } });
    }
  }
  await tx.orderTransferClaim.updateMany({ where: { supplierOrderId: order.id, supportTicketId: null }, data: { supportTicketId: ticketId } });
}
