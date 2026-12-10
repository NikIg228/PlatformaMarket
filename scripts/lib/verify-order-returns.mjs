import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { commerce } from "./verify-checkout-snapshot.mjs";
import { verifyCommerceAnalytics } from "./verify-commerce-analytics.mjs";
const require = createRequire(import.meta.url);

export async function verifyOrderReturns({ prisma, workflow, cases, pickup, execute, proof, buyerContext, supplierContext, reject, assert, request, buyer }) {
  const Logistics = require("../../apps/api/dist/src/modules/logistics/logistics.service.js").LogisticsService;
  const logistics = new Logistics(prisma);
  const [paid, cancellation, , , rejected, race] = cases;
  const read = value => workflow.get(value.order.id, value.buyerContext ?? buyerContext);
  const latestReturn = async value => (await read(value)).returns.at(-1);
  const command = async (value, action) => ({ ...action, expectedVersion: (await read(value)).version, idempotencyKey: randomUUID() });
  const create = async (value, quantity, installation = false) => logistics.createShipment(value.order.id, { warehouseId: value.order.items[0].warehouseId,
    method: "SUPPLIER_CITY", recipientName: "Synthetic buyer", items: [{ supplierOrderItemId: value.item.id, quantity }], fulfillmentSteps: installation ? [{ type: "DELIVERY" }, { type: "INSTALLATION" }] : [] }, supplierContext);
  const readShipment = shipment => prisma.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
  const transit = async (shipment, target) => {
    const current = await readShipment(shipment);
    return logistics.transitionShipment(shipment.id, { version: current.version, status: target }, supplierContext);
  };
  const prepare = async shipment => { for (const state of ["PLANNED", "PACKING", "READY"]) await transit(shipment, state); };
  const send = async shipment => { await prepare(shipment); await transit(shipment, "DISPATCHED"); };
  const refund = async (value, record) => {
    const recipient = value.buyerContext ?? buyerContext;
    await reject(() => execute(value, { action: "RECEIVE_MANUAL_REFUND", returnId: record.id }, recipient), 409, "Receipt before sent");
    const badProof = await proof(value, record.amountMinor.toString(), recipient.organizationId);
    await reject(() => execute(value, { action: "SEND_MANUAL_REFUND", returnId: record.id, documentId: badProof.id }), 409, "Buyer receipt used for refund");
    const doc = await proof(value, record.amountMinor.toString(), supplierContext.organizationId);
    await execute(value, { action: "SEND_MANUAL_REFUND", returnId: record.id, documentId: doc.id });
    assert((await latestReturn(value)).status === "REFUND_SENT", "Supplier fabricated refund receipt");
    await reject(() => execute(value, { action: "RECEIVE_MANUAL_REFUND", returnId: record.id }), 403, "Supplier received own refund");
    const receive = await command(value, { action: "RECEIVE_MANUAL_REFUND", returnId: record.id });
    const results = await Promise.all([workflow.execute(value.order.id, receive, recipient), workflow.execute(value.order.id, receive, recipient)]);
    assert(results[0].eventId === results[1].eventId && (await latestReturn(value)).status === "REFUND_RECEIVED", "Refund receipt replay failed");
  };
  await execute(paid, { action: "REQUEST_RETURN", kind: "OVERPAYMENT", reason: "Synthetic overpayment", items: [] }, buyerContext);
  const extra = await latestReturn(paid);
  assert(extra.amountMinor.eq(2), "Wrong exact overpayment amount");
  await reject(() => execute(paid, { action: "DECIDE_RETURN", returnId: extra.id, accepted: true, reason: "Synthetic accept" }, buyerContext), 403, "Buyer accepted own refund");
  await execute(paid, { action: "DECIDE_RETURN", returnId: extra.id, accepted: true, reason: "Synthetic accept" });
  await refund(paid, extra);
  await reject(() => execute(paid, { action: "REQUEST_RETURN", kind: "OVERPAYMENT", reason: "Duplicate overpayment", items: [] }, buyerContext), 409, "Refunding same excess twice");

  const stoppedShipment = await create(cancellation, 1);
  await prepare(stoppedShipment);
  const cancelCommand = await command(cancellation, { action: "REQUEST_RETURN", kind: "CANCELLATION", reason: "Synthetic cancellation", items: [] });
  const cancellationResults = await Promise.all([workflow.execute(cancellation.order.id, cancelCommand, buyerContext), workflow.execute(cancellation.order.id, cancelCommand, buyerContext)]);
  assert(cancellationResults[0].eventId === cancellationResults[1].eventId, "Cancellation request replay changed event");
  await reject(() => transit(stoppedShipment, "DISPATCHED"), 409, "Paid handoff while cancellation awaits decision");
  assert((await readShipment(stoppedShipment)).status === "READY" && (await readShipment(stoppedShipment)).dispatchedAt === null, "Held handoff wrote a shipment fact");
  const cancel = await latestReturn(cancellation);
  await execute(cancellation, { action: "DECIDE_RETURN", returnId: cancel.id, accepted: true, reason: "Supplier stopped packing" });
  assert((await read(cancellation)).status === "CANCELLED", "Accepted cancellation did not stop order");
  assert((await readShipment(stoppedShipment)).status === "CANCELLED", "Accepted cancellation left a ready shipment");
  const balance = await prisma.inventoryBalance.findUniqueOrThrow({ where: { id: cancellation.balanceId } });
  assert(balance.quantityOnHand.eq(10) && balance.quantityAvailable.eq(10) && balance.quantityReserved.eq(0), "Cancelled paid stock was not restored exactly once");
  await refund(cancellation, cancel);
  assert((await read(cancellation)).paymentStatus === "REFUNDED", "Complete cancelled refund not recorded");

  const rejectedShipment = await create(rejected, 2);
  await prepare(rejectedShipment);
  await execute(rejected, { action: "REQUEST_RETURN", kind: "CANCELLATION", reason: "Synthetic rejected cancellation", items: [] }, buyerContext);
  const denied = await latestReturn(rejected);
  await execute(rejected, { action: "DECIDE_RETURN", returnId: denied.id, accepted: false, reason: "Cannot stop preparation" });
  assert((await read(rejected)).paymentStatus === "PAID", "Rejected cancellation changed payment");
  await transit(rejectedShipment, "DISPATCHED");
  const first = await create(paid, 1), second = await create(paid, 1, true);
  await reject(() => create(paid, 1), 409, "Overship accepted quantity");
  await send(first);
  const failing = new Proxy(prisma, { get(target, key) {
    if (key !== "$transaction") return Reflect.get(target, key);
    return (callback, options) => target.$transaction(tx => callback(new Proxy(tx, { get(client, property) {
      if (property !== "outboxEvent") return Reflect.get(client, property);
      return new Proxy(client.outboxEvent, { get(model, operation) { if (operation !== "create") return Reflect.get(model, operation); return () => { throw new Error("Synthetic receipt failure after accrual"); }; } });
    } })), options);
  } });
  const Workflow = require("../../apps/api/dist/src/modules/commerce/order-workflow.service.js").OrderWorkflowService;
  const Access = require("../../apps/api/dist/src/modules/access-control/access-control.service.js").AccessControlService;
  const receiptBefore = await command(paid, { action: "RECEIVE_SHIPMENT", shipmentId: first.id, items: [{ shipmentItemId: first.items[0].id, deliveredQuantity: "0.5" }] });
  let failure;
  try { await new Workflow(failing, new Access(prisma)).execute(paid.order.id, receiptBefore, buyerContext); } catch (error) { failure = error; }
  assert(failure?.message === "Synthetic receipt failure after accrual", "Receipt rollback barrier not reached");
  assert((await prisma.shipmentItem.findUniqueOrThrow({ where: { id: first.items[0].id } })).deliveredQuantity.eq(0), "Failed receipt persisted goods");
  assert(await prisma.commerceMetricEvent.count({ where: { supplierOrderId: paid.order.id, kind: "RECEIVED" } }) === 0, "Failed receipt persisted commission");
  const partialReceipt = await command(paid, { action: "RECEIVE_SHIPMENT", shipmentId: first.id, items: [{ shipmentItemId: first.items[0].id, deliveredQuantity: "0.5" }] });
  const receipts = await Promise.all([workflow.execute(paid.order.id, partialReceipt, buyerContext), workflow.execute(paid.order.id, partialReceipt, buyerContext)]);
  assert(receipts[0].eventId === receipts[1].eventId, "Concurrent goods receipt did not replay");
  assert(await prisma.commerceMetricEvent.count({ where: { sourceKey: `workflow:${receipts[0].eventId}` } }) === 1, "Concurrent goods receipt duplicated accrual");
  await reject(() => execute(paid, { action: "RECEIVE_SHIPMENT", shipmentId: first.id, items: [{ shipmentItemId: first.items[0].id, deliveredQuantity: "0.4" }] }, buyerContext), 409, "Receipt decreased");
  await execute(paid, { action: "RECEIVE_SHIPMENT", shipmentId: first.id, items: [{ shipmentItemId: first.items[0].id, deliveredQuantity: "1" }] }, buyerContext);
  await send(second);
  assert((await read(paid)).status === "PARTIALLY_FULFILLED", "Second shipment regressed order progress");
  await reject(() => logistics.transitionFulfillmentStep(second.fulfillmentSteps[0].id, { status: "COMPLETED" }, supplierContext), 409, "Supplier fabricated goods receipt");
  await execute(paid, { action: "RECEIVE_SHIPMENT", shipmentId: second.id, items: [{ shipmentItemId: second.items[0].id, deliveredQuantity: "1" }] }, buyerContext);
  assert((await read(paid)).status === "PARTIALLY_FULFILLED", "Order closed before installation");
  const installation = second.fulfillmentSteps[1];
  await logistics.transitionFulfillmentStep(installation.id, { status: "IN_PROGRESS" }, supplierContext);
  await logistics.transitionFulfillmentStep(installation.id, { status: "COMPLETED" }, supplierContext);
  assert((await read(paid)).status === "DELIVERED", "Last fulfillment did not close received order");
  await reject(() => execute(paid, { action: "REQUEST_RETURN", kind: "CANCELLATION", reason: "Too late cancellation", items: [] }, buyerContext), 409, "Cancellation after dispatch");

  await execute(paid, { action: "REQUEST_RETURN", kind: "GOODS", reason: "Synthetic return", items: [{ orderItemId: paid.item.id, quantity: "1", condition: "Unopened packaging" }] }, buyerContext);
  const goods = await latestReturn(paid);
  assert(goods.amountMinor.eq("4503599627370497"), "Goods refund lost exact amount");
  await execute(paid, { action: "DECIDE_RETURN", returnId: goods.id, accepted: true, reason: "Accepted quantity and condition" });
  const earlyDoc = await proof(paid, goods.amountMinor.toString(), supplierContext.organizationId);
  await reject(() => execute(paid, { action: "SEND_MANUAL_REFUND", returnId: goods.id, documentId: earlyDoc.id }), 409, "Money returned before agreed goods received");
  await execute(paid, { action: "SEND_RETURN_GOODS", returnId: goods.id }, buyerContext);
  const returnReceipt = await command(paid, { action: "RECEIVE_RETURN_GOODS", returnId: goods.id });
  const returns = await Promise.all([workflow.execute(paid.order.id, returnReceipt, supplierContext), workflow.execute(paid.order.id, returnReceipt, supplierContext)]);
  assert(returns[0].eventId === returns[1].eventId, "Return receipt replay changed event");
  assert((await prisma.inventoryBalance.findUniqueOrThrow({ where: { id: paid.balanceId } })).quantityAvailable.eq(8), "Returned goods silently restocked");
  await refund(paid, goods);
  await reject(() => execute(paid, { action: "REQUEST_RETURN", kind: "GOODS", reason: "Too much returned", items: [{ orderItemId: paid.item.id, quantity: "2", condition: "Unopened packaging" }] }, buyerContext), 409, "Return exceeds remaining quantity");
  const response = await request(`/supplier-orders/${paid.order.id}/workflow`, { identity: buyer });
  assert(response.status === 200 && response.body.returns.at(-1).status === "REFUND_RECEIVED", "Return HTTP read contract");

  // Changed terms must still block checkout of the new purchase intention.
  const repeat = await command(paid, { action: "REORDER" });
  const repeated = await workflow.execute(paid.order.id, repeat, buyerContext);
  const replay = await workflow.execute(paid.order.id, repeat, buyerContext);
  assert(repeated.cartId && replay.cartId === repeated.cartId, "Reorder replay created another cart");
  await prisma.offerPrice.updateMany({ where: { offerId: paid.offerId }, data: { amountMinor: "4503599627370500" } });
  const validation = await commerce(prisma).validateCart(repeated.cartId, buyerContext);
  assert(validation.requiresAcceptance && !validation.canCheckout, "Reorder bypassed current price acceptance");
  await reject(() => execute(cancellation, { action: "REORDER" }, buyerContext), 409, "Reorder overwrote active cart");

  // The order lock serializes the two incompatible actions.
  const shipment = await create(race, 1);
  await prepare(shipment);
  const requestCancel = await command(race, { action: "REQUEST_RETURN", kind: "CANCELLATION", reason: "Cancellation before dispatch race", items: [] });
  const [requestResult, handoffResult] = await Promise.allSettled([workflow.execute(race.order.id, requestCancel, buyerContext), transit(shipment, "DISPATCHED")]);
  assert(requestResult.status !== handoffResult.status, "Request and handoff both committed or both failed");
  const loser = requestResult.status === "rejected" ? requestResult : handoffResult;
  assert(loser.reason?.getStatus?.() === 409, `Losing request or handoff did not return a conflict: ${loser.reason?.code ?? loser.reason?.message}`);
  if (requestResult.status === "fulfilled") {
    assert((await latestReturn(race)).status === "REQUESTED" && (await readShipment(shipment)).status === "READY", "Request winner did not hold handoff");
  } else {
    assert(!(await latestReturn(race)) && (await readShipment(shipment)).status === "DISPATCHED", "Handoff winner left a cancellation request");
  }
  console.log("CORE03: split/partial receipt, installation closure, refund stages/authority/exact amounts/replay, paid cancellation hold/stock/race, revalidated reorder PASS");
  await verifyCommerceAnalytics({ prisma, paid, cases, buyer, supplierContext, request, assert });

  const pickupShipment = quantity => logistics.createShipment(pickup.order.id, { warehouseId: pickup.item.warehouseId,
    method: "PICKUP", recipientName: "Synthetic buyer", items: [{ supplierOrderItemId: pickup.item.id, quantity }], fulfillmentSteps: [] }, supplierContext);
  const original = await pickupShipment(3);
  await prepare(original);
  const partialCancellation = await command(pickup, { action: "REQUEST_RETURN", kind: "PARTIAL_CANCELLATION", reason: "Reduce unissued pickup",
    items: [{ orderItemId: pickup.item.id, quantity: "1", condition: "Unissued" }] });
  const requests = await Promise.all([workflow.execute(pickup.order.id, partialCancellation, pickup.buyerContext), workflow.execute(pickup.order.id, partialCancellation, pickup.buyerContext)]);
  assert(requests[0].eventId === requests[1].eventId, "Partial cancellation request duplicated");
  await reject(() => transit(original, "DISPATCHED"), 409, "Partial cancellation failed to hold pickup");
  const record = await latestReturn(pickup);
  assert(record.amountMinor.eq(pickup.item.unitPriceMinor), "Partial cancellation refund is not one paid unit");
  const stock = () => prisma.inventoryBalance.findUniqueOrThrow({ where: { id: pickup.balanceId } });
  const before = await stock();
  const decision = await command(pickup, { action: "DECIDE_RETURN", returnId: record.id, accepted: true, reason: "One unit kept at warehouse" });
  const decisions = await Promise.all([workflow.execute(pickup.order.id, decision, supplierContext), workflow.execute(pickup.order.id, decision, supplierContext)]);
  const restored = await stock();
  assert(decisions[0].eventId === decisions[1].eventId && restored.quantityOnHand.eq(before.quantityOnHand.plus(1)) &&
    restored.quantityAvailable.eq(before.quantityAvailable.plus(1)) && restored.quantityReserved.eq(before.quantityReserved), "Partial cancellation did not restore exactly one paid unit");
  assert((await readShipment(original)).status === "CANCELLED" && (await read(pickup)).paymentSummary.overpaidAmountMinor === "0", "Partial cancellation left the original shipment or duplicated the refund as overpayment");
  await reject(() => pickupShipment(3), 409, "Overship after partial cancellation");
  const remainder = await pickupShipment(2);
  await send(remainder);
  await execute(pickup, { action: "RECEIVE_SHIPMENT", shipmentId: remainder.id,
    items: [{ shipmentItemId: remainder.items[0].id, deliveredQuantity: "2" }] }, pickup.buyerContext);
  await refund(pickup, record);
  const final = await read(pickup);
  assert(final.status === "DELIVERED" && final.paymentStatus === "PAID" && final.returns.length === 1 && final.returns[0].status === "REFUND_RECEIVED", "Partial cancellation changes final payment or returns twice");
  await reject(() => execute(pickup, { action: "REQUEST_RETURN", kind: "OVERPAYMENT", reason: "Duplicate partial cancellation", items: [] }, pickup.buyerContext), 409, "Refunded cancellation entered overpayment");
  console.log("P08: cancel 1 of 3 paid pickup units, restore one, receive 2, and refund once under concurrent replay PASS");
}
