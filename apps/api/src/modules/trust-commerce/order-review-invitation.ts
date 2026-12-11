import type { Prisma } from "@prisma/client";
import { membershipPermission } from "../access-control/access-mode";
import { fullyReceived } from "./order-review-eligibility";

export const orderReviewInvitation = {
  eventType: "OrderReviewInvitation",
  subject: "Оцените поставщика",
  body: "Заказ получен полностью. Если хотите, оставьте отзыв в заказе.",
};

export async function inviteOrderReviewer(tx: Prisma.TransactionClient, order: {
  id: string;
  buyerOrganizationId: string;
  items: Parameters<typeof fullyReceived>[0]["items"];
}, actorId: string, at: Date) {
  const shipments = await tx.shipment.findMany({ where: { supplierOrderId: order.id }, select: {
    status: true, items: { select: { supplierOrderItemId: true, deliveredQuantity: true } },
  } });
  if (!fullyReceived({ items: order.items, shipments })) return;
  const receiver = await tx.organizationMembership.findFirst({ where: {
    organizationId: order.buyerOrganizationId, userId: actorId, status: "ACTIVE", user: { status: "ACTIVE" }, organization: { status: "ACTIVE" },
    AND: ["trust.review.create", "notification.view"].map(code => membershipPermission(order.buyerOrganizationId, code)),
  }, select: { id: true } });
  if (!receiver) return;
  const review = await tx.verifiedReview.findUnique({ where: { supplierOrderId_reviewerOrganizationId_targetKey: {
    supplierOrderId: order.id, reviewerOrganizationId: order.buyerOrganizationId, targetKey: "SUPPLIER",
  } }, select: { id: true } });
  if (review) return;
  await tx.notification.createMany({ skipDuplicates: true, data: {
    ...orderReviewInvitation, channel: "IN_APP", status: "SENT", scheduledAt: at, sentAt: at,
    recipientOrganizationId: order.buyerOrganizationId, recipientUserId: actorId,
    aggregateType: "SupplierOrder", aggregateId: order.id, idempotencyKey: `order-review-invitation:${order.id}`,
  } });
}
