import { ConflictException, NotFoundException } from "@nestjs/common";
import type { Prisma, Shipment } from "@prisma/client";
import type { OrderWorkflowCommand } from "@marketplace/schemas";
import { assertShipmentLotsUsable, lockInventoryBalances } from "../inventory/lot-eligibility";
import { agreedPlatformaPlan, canCancelPlatformaDelivery, isPlatformaTestShipment, platformaTestEnabled,
  platformaTestPayment, platformaTestPaymentContext } from "./platforma-delivery-trips";
import type { Order } from "./order-workflow.service";

type Command = Extract<OrderWorkflowCommand, { action: "UPDATE_PLATFORMA_TEST_CARRIER" | "CANCEL_PLATFORMA_DELIVERY" }>;

export async function assertPlatformaHandover(tx: Prisma.TransactionClient, order: Order, shipment: Shipment) {
  if (!isPlatformaTestShipment(order, shipment)) return;
  const carrier = await tx.platformaTestCarrierRequest.findUnique({ where: { externalId: shipment.shipmentNumber },
    select: { status: true, trip: { select: { supplierOrderId: true, number: true } } } });
  if (!platformaTestEnabled(order) || carrier?.status !== "HANDED_OVER" ||
      carrier.trip.supplierOrderId !== order.id || carrier.trip.number !== shipment.deliveryTripNumber) {
    throw new ConflictException("Дождитесь подтверждения вручения перевозчиком.");
  }
}

/** Called with the supplier-order lock held. The test carrier and test refund have no external effects. */
export async function executePlatformaDelivery(tx: Prisma.TransactionClient, order: Order, input: Command, now: Date) {
  const plan = agreedPlatformaPlan(order.agreedProposalSnapshot);
  if (!plan || !platformaTestEnabled(order)) throw new NotFoundException("Тестовая доставка недоступна.");
  const plannedTrip = plan.trips.find(trip => trip.number === input.tripNumber);
  const trip = await tx.platformaDeliveryTrip.findUnique({ where: { supplierOrderId_number: { supplierOrderId: order.id, number: input.tripNumber } },
    include: { carrierRequest: true } });
  if (!plannedTrip || !trip || trip.quoteId !== plan.quoteId || !trip.amountMinor.eq(plannedTrip.deliveryAmountMinor) ||
      !trip.paidAt || !trip.paymentReference || ["CANCELLED", "REJECTED", "RETURN_DISPUTE", "DELIVERED"].includes(order.status)) {
    throw new ConflictException("Действие недоступно для этой партии.");
  }
  if (trip.bookingIssue === "RESPONSE_UNKNOWN") throw new ConflictException("Сначала сверьте заявку перевозчика.");
  const carrier = trip.carrierRequest;
  const shipment = carrier ? await tx.shipment.findFirst({ where: { supplierOrderId: order.id, deliveryTripNumber: trip.number,
    shipmentNumber: carrier.externalId, method: "MARKETPLACE_LOGISTICS" }, include: { items: true } }) : null;
  if (carrier && !shipment) throw new ConflictException("Заявку перевозчика нужно сверить с отправлением.");

  if (input.action === "CANCEL_PLATFORMA_DELIVERY") {
    if (!canCancelPlatformaDelivery(trip) || (shipment && shipment.status !== "READY"))
      throw new ConflictException("Оплаченную доставку можно отменить до передачи перевозчику.");
    const refund = await platformaTestPayment.refund(platformaTestPaymentContext, { paymentIntentId: trip.id,
      paymentAllocationId: trip.paymentReference, amountMinor: trip.amountMinor.toString(), currency: order.currency,
      idempotencyKey: `platforma-delivery-refund:${trip.id}`, reason: "Тестовая отмена доставки до передачи" });
    if (refund.status !== "SUCCEEDED") throw new ConflictException("Тестовый возврат доставки не подтверждён.");
    await tx.platformaDeliveryTrip.update({ where: { id: trip.id }, data: { refundedAt: now, refundReference: refund.externalId } });
    if (carrier) await tx.platformaTestCarrierRequest.update({ where: { tripId: trip.id }, data: { status: "CANCELLED" } });
    if (shipment) {
      await tx.shipment.update({ where: { id: shipment.id }, data: { status: "CANCELLED", version: { increment: 1 } } });
      await tx.fulfillmentStep.updateMany({ where: { shipmentId: shipment.id, type: "DELIVERY" }, data: { status: "CANCELLED" } });
    }
    return { tripNumber: trip.number, carrierStatus: carrier ? "CANCELLED" : null, refundReference: refund.externalId,
      refundAmountMinor: trip.amountMinor.toString() };
  }

  const inTransit = input.status === "IN_TRANSIT";
  if (!carrier || !shipment || trip.refundedAt || carrier.status !== (inTransit ? "BOOKED" : "IN_TRANSIT") ||
      shipment.status !== (inTransit ? "READY" : "IN_TRANSIT")) {
    throw new ConflictException("Статус перевозчика уже учтён или получен вне очереди.");
  }
  if (inTransit) {
    if (await tx.orderManualReturn.count({ where: { supplierOrderId: order.id, kind: "CANCELLATION", status: "REQUESTED" } }))
      throw new ConflictException("Передача приостановлена до решения об отмене заказа.");
    const items = order.items.filter(item => shipment.items.some(line => line.supplierOrderItemId === item.id));
    await lockInventoryBalances(tx, items.flatMap(item => item.reservation ? [item.reservation.inventoryBalanceId] : []));
    await assertShipmentLotsUsable(tx, order.supplierOrganizationId, items);
    await tx.shipment.update({ where: { id: shipment.id }, data: { status: "IN_TRANSIT", dispatchedAt: now, version: { increment: 1 } } });
    await tx.fulfillmentStep.updateMany({ where: { shipmentId: shipment.id, type: "DELIVERY" }, data: { status: "IN_PROGRESS", startedAt: now } });
  }
  await tx.platformaTestCarrierRequest.update({ where: { tripId: trip.id }, data: { status: input.status } });
  return { tripNumber: trip.number, carrierStatus: input.status, carrierRequest: carrier.externalId };
}
