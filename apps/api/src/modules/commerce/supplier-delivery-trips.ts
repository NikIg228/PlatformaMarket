import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { orderProposalSnapshotSchema, platformaDeliveryTrips, supplierDeliveryTrips } from "@marketplace/schemas";
import { allocatePaidPart } from "./order-paid-parts";
import { consumeOrderStock, unpaidOrderStock } from "./manual-order-stock";
import type { Order } from "./order-workflow.service";

export function agreedSupplierTrips(snapshot: unknown) {
  const parsed = orderProposalSnapshotSchema.safeParse(snapshot);
  return parsed.success ? supplierDeliveryTrips(parsed.data) : [];
}

/** The clinic already accepted this composition, schedule and price in the order proposal. */
export async function allocateFirstTrip(tx: Prisma.TransactionClient, order: Order, confirmedMinor: Prisma.Decimal, now: Date) {
  const parsed = orderProposalSnapshotSchema.safeParse(order.agreedProposalSnapshot);
  if (!parsed.success) return;
  const platforma = parsed.data.proposal.delivery.method === "PLATFORMA";
  const trips = platforma ? platformaDeliveryTrips(parsed.data) : supplierDeliveryTrips(parsed.data);
  if (trips.length !== 2 || order.items.some(item => item.paidPartQuantity.gt(0))) return;
  const first = trips[0];
  const amount = platforma ? first.goodsAmountMinor : first.totalAmountMinor;
  if (confirmedMinor.lt(amount)) return;
  const agreement = await tx.orderProposal.findFirst({ where: { supplierOrderId: order.id, status: "ACCEPTED" }, orderBy: { sequence: "desc" } });
  if (!agreement?.decidedById) throw new ConflictException("Требуется согласие клиники на график доставки.");
  const claims = await tx.orderTransferClaim.findMany({ where: { supplierOrderId: order.id, status: "CONFIRMED" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const allocations = allocatePaidPart(BigInt(amount), claims.map(claim => ({
    claimId: claim.id, amountMinor: (claim.correctedAmountMinor ?? claim.receivedAmountMinor ?? claim.amountMinor).toString(),
  })), []);
  const quantities = new Map(first.items.map(line => [line.itemId, new Prisma.Decimal(line.quantity)]));
  const itemsSnapshot = first.items.map(line => {
    const item = order.items.find(candidate => candidate.id === line.itemId);
    if (!item || item.acceptedQuantity.lt(line.quantity)) throw new ConflictException("Согласованный состав первого выезда изменился.");
    return { itemId: line.itemId, quantity: line.quantity, previousQuantity: "0", unitPriceMinor: item.unitPriceMinor.toString(), amountMinor: line.firstAmountMinor };
  });
  await consumeOrderStock(tx, unpaidOrderStock(order), quantities);
  for (const [id, quantity] of quantities) await tx.supplierOrderItem.update({ where: { id }, data: { paidPartQuantity: { increment: quantity } } });
  const part = await tx.orderPaidPart.create({ data: { supplierOrderId: order.id, invoiceDocumentId: order.manualInvoiceDocumentId!,
    status: "ACCEPTED", orderVersion: order.version, amountMinor: amount, deliveryAmountMinor: platforma ? "0" : first.deliveryAmountMinor,
    itemsSnapshot, allocations, proposedById: agreement.proposedById, decidedById: agreement.decidedById, decidedAt: agreement.decidedAt ?? now } });
  await tx.outboxEvent.create({ data: { aggregateType: "SupplierOrder", aggregateId: order.id, eventType: "OrderDeliveryTripFunded",
    payload: { buyerOrganizationId: order.buyerOrganizationId, supplierOrganizationId: order.supplierOrganizationId, partId: part.id, tripNumber: first.number } } });
}
