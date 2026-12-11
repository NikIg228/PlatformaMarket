import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { commerce } from "./verify-checkout-snapshot.mjs";
import { verifyCommerceAnalytics } from "./verify-commerce-analytics.mjs";
const require = createRequire(import.meta.url);

export async function verifyOrderReturns({ prisma, workflow, cases, pickup, createPaidPickup, createWaitPickup, createReplacementPickup, replacementOffer, execute, proof, buyerContext, supplierContext, reject, assert, request, buyer }) {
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
  const refund = async (value, record, afterSend, sentAt) => {
    const recipient = value.buyerContext ?? buyerContext;
    await reject(() => execute(value, { action: "RECEIVE_MANUAL_REFUND", returnId: record.id }, recipient), 409, "Receipt before sent");
    const badProof = await proof(value, record.amountMinor.toString(), recipient.organizationId);
    await reject(() => execute(value, { action: "SEND_MANUAL_REFUND", returnId: record.id, documentId: badProof.id }), 409, "Buyer receipt used for refund");
    const doc = await proof(value, record.amountMinor.toString(), supplierContext.organizationId);
    const action = { action: "SEND_MANUAL_REFUND", returnId: record.id, documentId: doc.id };
    if (sentAt) await workflow.execute(value.order.id, await command(value, action), supplierContext, sentAt);
    else await execute(value, action);
    assert((await latestReturn(value)).status === "REFUND_SENT", "Supplier fabricated refund receipt");
    await afterSend?.(doc);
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

  const pickupShipment = (value, quantity) => logistics.createShipment(value.order.id, { warehouseId: value.item.warehouseId,
    method: "PICKUP", recipientName: "Synthetic buyer", items: [{ supplierOrderItemId: value.item.id, quantity }], fulfillmentSteps: [] }, supplierContext);
  const original = await pickupShipment(pickup, 3);
  await prepare(original);
  const cancelOne = { action: "REQUEST_RETURN", kind: "PARTIAL_CANCELLATION", reason: "Reduce unissued pickup",
    items: [{ orderItemId: pickup.item.id, quantity: "1", condition: "Unissued" }] };
  const stock = () => prisma.inventoryBalance.findUniqueOrThrow({ where: { id: pickup.balanceId } });
  const before = await stock();
  const withdrawnHistory = [];
  async function confirmWithdrawal(record) {
    const resume = await command(pickup, { action: "CONFIRM_PICKUP_RESUMPTION", returnId: record.id });
    await reject(() => workflow.execute(pickup.order.id, resume, pickup.buyerContext), 403, "Buyer confirmed supplier fulfillment");
    await reject(() => transit(original, "DISPATCHED"), 409, "Withdrawal released hold before supplier confirmation");
    const reservation = await prisma.inventoryReservation.findUniqueOrThrow({ where: { supplierOrderItemId: pickup.item.id } });
    await prisma.inventoryReservation.update({ where: { id: reservation.id }, data: { status: "RELEASED" } });
    try {
      await reject(() => workflow.execute(pickup.order.id, resume, supplierContext), 409, "Pickup resumed without consumed stock");
      assert((await latestReturn(pickup)).status === "WITHDRAWAL_REQUESTED", "Failed resumption closed the hold");
    } finally {
      await prisma.inventoryReservation.update({ where: { id: reservation.id }, data: { status: reservation.status } });
    }
    const reread = await read(pickup);
    const confirmed = await Promise.all([workflow.execute(pickup.order.id, resume, supplierContext), workflow.execute(pickup.order.id, resume, supplierContext)]);
    assert(confirmed[0].eventId === confirmed[1].eventId && (await latestReturn(pickup)).status === "WITHDRAWN", "Resumption did not replay/close");
    const unchanged = await stock();
    const resumed = await read(pickup);
    assert(unchanged.quantityOnHand.eq(before.quantityOnHand) && unchanged.quantityAvailable.eq(before.quantityAvailable) &&
      unchanged.quantityReserved.eq(before.quantityReserved) && resumed.order.items[0].acceptedQuantity.eq(3) &&
      resumed.paymentSummary.confirmedAmountMinor === reread.paymentSummary.confirmedAmountMinor &&
      resumed.paymentSummary.overpaidAmountMinor === "0" && (await readShipment(original)).status === "READY", "Withdrawal changed paid goods, money or the ready shipment");
    withdrawnHistory.push(record.id);
  }

  await execute(pickup, cancelOne, pickup.buyerContext);
  const firstRequest = await latestReturn(pickup);
  const withdrawAction = record => ({ action: "WITHDRAW_PARTIAL_CANCELLATION", returnId: record.id });
  const acceptAction = record => ({ action: "DECIDE_RETURN", returnId: record.id, accepted: true, reason: "One unit kept at warehouse" });
  const withdraw = await command(pickup, withdrawAction(firstRequest));
  await reject(() => workflow.execute(pickup.order.id, withdraw, supplierContext), 403, "Supplier withdrew clinic's request");
  const withdrawn = await Promise.all([workflow.execute(pickup.order.id, withdraw, pickup.buyerContext), workflow.execute(pickup.order.id, withdraw, pickup.buyerContext)]);
  assert(withdrawn[0].eventId === withdrawn[1].eventId && (await latestReturn(pickup)).status === "WITHDRAWAL_REQUESTED", "Withdrawal did not replay");
  await reject(() => execute(pickup, acceptAction(firstRequest)), 409, "Supplier accepted already withdrawn request");
  await confirmWithdrawal(firstRequest);

  const partialCancellation = await command(pickup, cancelOne);
  const requests = await Promise.all([workflow.execute(pickup.order.id, partialCancellation, pickup.buyerContext), workflow.execute(pickup.order.id, partialCancellation, pickup.buyerContext)]);
  assert(requests[0].eventId === requests[1].eventId, "Partial cancellation request duplicated");
  await reject(() => transit(original, "DISPATCHED"), 409, "Partial cancellation failed to hold pickup");
  let record = await latestReturn(pickup);
  assert(record.amountMinor.eq(pickup.item.unitPriceMinor), "Partial cancellation refund is not one paid unit");
  const competingWithdrawal = await command(pickup, withdrawAction(record));
  let decision = await command(pickup, acceptAction(record));
  const [withdrawRace, acceptRace] = await Promise.allSettled([
    workflow.execute(pickup.order.id, competingWithdrawal, pickup.buyerContext), workflow.execute(pickup.order.id, decision, supplierContext),
  ]);
  assert(withdrawRace.status !== acceptRace.status, "Withdrawal and acceptance both committed or both failed");
  const raceLoser = withdrawRace.status === "rejected" ? withdrawRace : acceptRace;
  assert(raceLoser.reason?.getStatus?.() === 409, "Losing withdrawal/acceptance did not return conflict");
  if (withdrawRace.status === "fulfilled") {
    await confirmWithdrawal(record);
    await execute(pickup, cancelOne, pickup.buyerContext);
    record = await latestReturn(pickup);
    decision = await command(pickup, acceptAction(record));
  }
  const decisions = await Promise.all([workflow.execute(pickup.order.id, decision, supplierContext), workflow.execute(pickup.order.id, decision, supplierContext)]);
  await reject(() => execute(pickup, withdrawAction(record), pickup.buyerContext), 409, "Withdrawal reversed accepted cancellation");
  const restored = await stock();
  assert(decisions[0].eventId === decisions[1].eventId && restored.quantityOnHand.eq(before.quantityOnHand.plus(1)) &&
    restored.quantityAvailable.eq(before.quantityAvailable.plus(1)) && restored.quantityReserved.eq(before.quantityReserved), "Partial cancellation did not restore exactly one paid unit");
  assert((await readShipment(original)).status === "CANCELLED" && (await read(pickup)).paymentSummary.overpaidAmountMinor === "0", "Partial cancellation left the original shipment or duplicated the refund as overpayment");
  await reject(() => pickupShipment(pickup, 3), 409, "Overship after partial cancellation");
  const remainder = await pickupShipment(pickup, 2);
  await send(remainder);
  await execute(pickup, { action: "RECEIVE_SHIPMENT", shipmentId: remainder.id,
    items: [{ shipmentItemId: remainder.items[0].id, deliveredQuantity: "2" }] }, pickup.buyerContext);
  await refund(pickup, record);
  const final = await read(pickup);
  assert(final.status === "DELIVERED" && final.paymentStatus === "PAID" && final.returns.length === withdrawnHistory.length + 1 &&
    final.returns.filter(value => value.status === "REFUND_RECEIVED").length === 1 &&
    final.returns.filter(value => withdrawnHistory.includes(value.id)).every(value => value.status === "WITHDRAWN" && !value.refundSentAt),
    "Partial cancellation changed final payment, withdrawal history or returned money twice");
  await reject(() => execute(pickup, { action: "REQUEST_RETURN", kind: "OVERPAYMENT", reason: "Duplicate partial cancellation", items: [] }, pickup.buyerContext), 409, "Refunded cancellation entered overpayment");
  console.log("P08: cancel 1 of 3 paid pickup units, restore one, receive 2, and refund once under concurrent replay PASS");
  console.log("P08 T10: withdraw, hold, stock recheck, role denial, concurrent withdrawal vs acceptance, unchanged paid quantities and refund history PASS");

  for (const [index, accepted] of [[65, true], [66, false]]) {
    const value = await createPaidPickup(index);
    const ready = await pickupShipment(value, 3);
    await prepare(ready);
    const beforeDefect = await prisma.inventoryBalance.findUniqueOrThrow({ where: { id: value.balanceId } });
    const proposed = { action: "PROPOSE_PICKUP_DEFECT_REDUCTION", reason: "Synthetic defect detected at packing", items: [{ orderItemId: value.item.id, quantity: "1" }] };
    const propose = await command(value, proposed);
    await reject(() => workflow.execute(value.order.id, propose, value.buyerContext), 403, "Buyer proposed supplier defect");
    await reject(() => execute(value, { ...proposed, items: [{ orderItemId: value.item.id, quantity: "3" }] }), 409, "Whole cancellation proposed as reduction");
    const proposals = await Promise.all([workflow.execute(value.order.id, propose, supplierContext), workflow.execute(value.order.id, propose, supplierContext)]);
    assert(proposals[0].eventId === proposals[1].eventId, "Defect proposal replay changed event");
    await reject(() => execute(value, proposed), 409, "Second open defect proposal");
    const defect = await latestReturn(value);
    const shown = await request(`/supplier-orders/${value.order.id}/workflow`, { identity: value.purchaser });
    assert(shown.status === 200 && shown.body.returns[0].kind === "PICKUP_DEFECT" && shown.body.returns[0].amountMinor === value.item.unitPriceMinor.toString() &&
      shown.body.returns[0].items[0].previousQuantity === "3" && shown.body.returns[0].items[0].remainingQuantity === "2", "Defect HTTP snapshot missing agreed quantities");
    assert((await request(`/supplier-orders/${value.order.id}/workflow`, { identity: buyer })).status === 404, "Defect visible to a foreign buyer");
    await reject(() => transit(ready, "DISPATCHED"), 409, "Defect proposal did not hold handoff");
    await reject(() => execute(value, { action: "DECIDE_RETURN", returnId: defect.id, accepted: true, reason: "Synthetic bypass" }), 409, "Supplier accepted its own proposal through return route");
    const choose = { action: "DECIDE_PICKUP_DEFECT_REDUCTION", returnId: defect.id, accepted };
    const decision = await command(value, choose);
    await reject(() => workflow.execute(value.order.id, decision, supplierContext), 403, "Supplier decided clinic proposal");
    const decisions = await Promise.all([workflow.execute(value.order.id, decision, value.buyerContext), workflow.execute(value.order.id, decision, value.buyerContext)]);
    assert(decisions[0].eventId === decisions[1].eventId, "Defect decision replay changed event");
    await reject(() => execute(value, { ...choose, accepted: !accepted }, value.buyerContext), 409, "Changed decision on a closed proposal");
    if (accepted) {
      const reduced = await read(value);
      assert((await readShipment(ready)).status === "CANCELLED" && reduced.order.items[0].acceptedQuantity.eq(2) &&
        reduced.paymentSummary.overpaidAmountMinor === "0" && (await latestReturn(value)).status === "AGREED",
        "Defect approval did not preserve original confirmed money and the reduced pickup");
      await reject(() => pickupShipment(value, 3), 409, "Overissue after defect reduction");
      const two = await pickupShipment(value, 2);
      await send(two);
      await execute(value, { action: "RECEIVE_SHIPMENT", shipmentId: two.id,
        items: [{ shipmentItemId: two.items[0].id, deliveredQuantity: "2" }] }, value.buyerContext);
      await refund(value, defect);
      assert((await read(value)).returns.length === 1 && (await latestReturn(value)).status === "REFUND_RECEIVED", "Defect refund not settled exactly once");
    } else {
      assert((await read(value)).order.items[0].acceptedQuantity.eq(3) && (await latestReturn(value)).status === "DEFECT_PROPOSAL_DECLINED",
        "Refusal silently reduced the order or closed the hold");
      await reject(() => transit(ready, "DISPATCHED"), 409, "Refusal silently resumed issuance");
      await reject(() => execute(value, { action: "SEND_MANUAL_REFUND", returnId: defect.id, documentId: randomUUID() }), 409, "Refund after refused defect proposal");
    }
    const afterDefect = await prisma.inventoryBalance.findUniqueOrThrow({ where: { id: value.balanceId } });
    assert(afterDefect.quantityOnHand.eq(beforeDefect.quantityOnHand) && afterDefect.quantityAvailable.eq(beforeDefect.quantityAvailable) &&
      afterDefect.quantityReserved.eq(beforeDefect.quantityReserved), "Defective goods were put back into inventory");
  }
  console.log("P08 T11: supplier defect proposal, buyer preview/accept/refuse, stock kept out, handoff hold, role/tenant and refund replay PASS");

  const waiting = await createWaitPickup(67);
  const ready = await pickupShipment(waiting, 3);
  await prepare(ready);
  const originalStock = await prisma.inventoryBalance.findUniqueOrThrow({ where: { id: waiting.balanceId } });
  const originalReservation = await prisma.inventoryReservation.findUniqueOrThrow({ where: { supplierOrderItemId: waiting.item.id } });
  const initial = await read(waiting);
  const originalDate = initial.order.agreedProposalSnapshot.proposal.delivery.readyAt;
  const proposedDate = new Date(Date.parse(originalDate) + 86_400_000).toISOString();
  const offerWait = { action: "PROPOSE_PICKUP_DEFECT_WAIT", reason: "Synthetic damaged unit", orderItemId: waiting.item.id, quantity: "1", readyAt: proposedDate };
  const agreeWait = { action: "DECIDE_PICKUP_DEFECT_WAIT", accepted: true };
  const secureWait = { action: "SECURE_PICKUP_DEFECT_STOCK" };
  const replacement = { referenceType: "PICKUP_DEFECT_WAIT", referenceId: waiting.order.id };
  await reject(() => execute(waiting, offerWait, waiting.buyerContext), 403, "Buyer proposed a supplier deadline");
  await reject(() => execute(waiting, { ...offerWait, readyAt: originalDate }), 409, "Replacement date did not move forward");
  const proposeWait = await command(waiting, offerWait);
  const proposals = await Promise.all([workflow.execute(waiting.order.id, proposeWait, supplierContext), workflow.execute(waiting.order.id, proposeWait, supplierContext)]);
  assert(proposals[0].eventId === proposals[1].eventId && (await read(waiting)).pickupDefectWait.acceptedAt === null, "Unaccepted wait changed the agreed date or duplicated");
  await reject(() => transit(ready, "DISPATCHED"), 409, "Handoff before the clinic agreed");
  await reject(() => execute(waiting, agreeWait, supplierContext), 403, "Supplier approved its own deadline");
  await reject(() => execute(waiting, secureWait), 409, "Reserved a replacement without agreement");
  const agree = await command(waiting, agreeWait);
  const agreed = await Promise.all([workflow.execute(waiting.order.id, agree, waiting.buyerContext), workflow.execute(waiting.order.id, agree, waiting.buyerContext)]);
  const waitingStock = await read(waiting);
  assert(agreed[0].eventId === agreed[1].eventId && waitingStock.pickupDefectWait.status === "AWAITING_STOCK" &&
    waitingStock.pickupDefectWait.proposedReadyAt === proposedDate && waitingStock.order.agreedProposalSnapshot.proposal.delivery.readyAt === originalDate &&
    await prisma.inventoryReservation.count({ where: replacement }) === 0, "Wait agreement modified the original invoice schedule or took stock");
  await reject(() => transit(ready, "DISPATCHED"), 409, "Handoff before securing stock");
  await reject(() => execute(waiting, { action: "REQUEST_RETURN", kind: "CANCELLATION", reason: "Synthetic conflicting request", items: [] }, waiting.buyerContext), 409, "Concurrent cancellation opened during wait");
  await reject(() => execute(waiting, secureWait, waiting.buyerContext), 403, "Buyer allocated seller stock");
  await prisma.inventoryBalance.update({ where: { id: waiting.balanceId }, data: { quantityAvailable: 0, safetyStock: originalStock.quantityOnHand.minus(originalStock.quantityReserved) } });
  try {
    await reject(() => execute(waiting, secureWait), 409, "Secured unavailable replacement stock");
    assert((await read(waiting)).pickupDefectWait.status === "AWAITING_STOCK" && await prisma.inventoryReservation.count({ where: replacement }) === 0,
      "Failed stock verification released the paid wait or left a reservation");
  } finally {
    await prisma.inventoryBalance.update({ where: { id: waiting.balanceId }, data: { quantityAvailable: originalStock.quantityAvailable, safetyStock: originalStock.safetyStock } });
  }
  const secure = await command(waiting, secureWait);
  const secured = await Promise.all([workflow.execute(waiting.order.id, secure, supplierContext), workflow.execute(waiting.order.id, secure, supplierContext)]);
  const records = await prisma.inventoryReservation.findMany({ where: replacement });
  const after = await prisma.inventoryBalance.findUniqueOrThrow({ where: { id: waiting.balanceId } });
  assert(secured[0].eventId === secured[1].eventId && records.length === 1 && records[0].quantity.eq(1) && records[0].status === "CONSUMED" &&
    records[0].inventoryLotId === originalReservation.inventoryLotId &&
    after.quantityOnHand.eq(originalStock.quantityOnHand.minus(1)) && after.quantityAvailable.eq(originalStock.quantityAvailable.minus(1)) &&
    after.quantityReserved.eq(originalStock.quantityReserved), "Replacement did not consume exactly one usable unit");
  await reject(() => execute(waiting, secureWait), 409, "Duplicate replacement allocation");
  await transit(ready, "DISPATCHED");
  await execute(waiting, { action: "RECEIVE_SHIPMENT", shipmentId: ready.id,
    items: [{ shipmentItemId: ready.items[0].id, deliveredQuantity: "3" }] }, waiting.buyerContext);
  const full = await read(waiting);
  assert(full.status === "DELIVERED" && full.order.items[0].acceptedQuantity.eq(3) && full.invoiceDocumentId === waiting.invoiceId &&
    full.paymentSummary.remainingAmountMinor === "0" && full.paymentSummary.overpaidAmountMinor === "0" &&
    full.returns.length === 0 && full.pickupDefectWait.proposedReadyAt === proposedDate, "Waiting altered payment, quantity or date at receipt");
  console.log("P08 T11 wait: hold before and after consent, dated snapshot, unavailable stock, exact same-lot replacement, replay and full paid receipt PASS");

  await verifyPickupReplacement({ prisma, read, createReplacementPickup, pickupShipment, prepare, send, readShipment, transit, command,
    buyer, supplierContext, logistics, replacementOffer, request, execute, reject, assert });
  await verifyPickupReplacementExpiry({ prisma, read, createReplacementPickup, pickupShipment, prepare, transit, command,
    supplierContext, replacementOffer, request, reject, assert });
  await verifyExpiredPickupReduction({ prisma, read, createReplacementPickup, pickupShipment, prepare, send, readShipment,
    transit, command, supplierContext, replacementOffer, request, execute, refund, proof, reject, assert, buyer, workflow });
}

async function verifyPickupReplacement({ prisma, read, createReplacementPickup, pickupShipment, prepare, send, readShipment, transit, command,
  buyer, supplierContext, logistics, replacementOffer, request, execute, reject, assert }) {
  const mixed = await createReplacementPickup(68);
  const oldShipment = await pickupShipment(mixed, 3);
  await prepare(oldShipment);
  const beforeReplacement = await read(mixed);
  const stockAt = id => prisma.inventoryBalance.findUniqueOrThrow({ where: { id } });
  const [originalBefore, alternativeBefore] = await Promise.all([stockAt(mixed.balanceId), stockAt(replacementOffer.balanceId)]);
  const basePrice = await prisma.offerPrice.findFirstOrThrow({ where: { offerId: replacementOffer.offerId, status: "ACTIVE" } });
  const path = `/supplier-orders/${mixed.order.id}/workflow`;
  const seller = { userId: supplierContext.actorId, organizationId: supplierContext.organizationId };
  const post = (identity, body) => request(path, { method: "POST", identity, body });
  const proposed = await command(mixed, { action: "PROPOSE_PICKUP_DEFECT_REPLACEMENT", orderItemId: mixed.item.id,
    replacementOfferId: replacementOffer.offerId, reason: "Synthetic alternative for one damaged sale unit",
    readyAt: new Date(Date.parse(beforeReplacement.order.agreedProposalSnapshot.proposal.delivery.readyAt) + 86_400_000).toISOString() });
  assert((await post(mixed.purchaser, proposed)).status === 403, "Buyer proposed a replacement on behalf of the supplier");
  assert((await post(seller, { ...proposed, replacementOfferId: mixed.item.offerId })).status === 409, "Accepted the original SKU as a different product");
  const published = await post(seller, proposed);
  const view = await request(path, { identity: mixed.purchaser });
  assert(published.status === 201 && (await post(seller, proposed)).body.eventId === published.body.eventId && view.status === 200 &&
    view.body.pickupDefectWait.replacement.offerId === replacementOffer.offerId && view.body.pickupDefectWait.quantity === "1" &&
    view.body.pickupDefectWait.proposedReadyAt === proposed.readyAt, "Clinic could not inspect the exact replacement terms");
  assert((await request(path, { identity: buyer })).status === 404, "Foreign tenant read a replacement proposal");
  await reject(() => transit(oldShipment, "DISPATCHED"), 409, "Pending replacement did not hold pickup");
  await reject(() => execute(mixed, { action: "DECIDE_PICKUP_DEFECT_WAIT", accepted: true }, mixed.buyerContext), 409, "Wait action accepted an alternative SKU");
  const accept = await command(mixed, { action: "DECIDE_PICKUP_DEFECT_REPLACEMENT", accepted: true });
  assert((await post(seller, accept)).status === 403, "Supplier approved its own replacement");
  const footprint = { referenceType: "PICKUP_DEFECT_REPLACEMENT", referenceId: mixed.order.id };
  try {
    await prisma.offerPrice.update({ where: { id: basePrice.id }, data: { amountMinor: basePrice.amountMinor.plus(1) } });
    assert((await post(mixed.purchaser, accept)).status === 409, "Accepted a changed replacement price");
    await prisma.offerPrice.update({ where: { id: basePrice.id }, data: { amountMinor: basePrice.amountMinor } });
    await prisma.inventoryBalance.update({ where: { id: alternativeBefore.id }, data: { quantityAvailable: 0 } });
    assert((await post(mixed.purchaser, accept)).status === 409, "Accepted a replacement without stock");
    assert((await read(mixed)).version === accept.expectedVersion && await prisma.inventoryReservation.count({ where: footprint }) === 0,
      "Rejected price/stock checks left a partial acceptance or stock consumption");
    await reject(() => transit(oldShipment, "DISPATCHED"), 409, "Stockout cleared the handoff block");
  } finally {
    await prisma.offerPrice.update({ where: { id: basePrice.id }, data: { amountMinor: basePrice.amountMinor } });
    await prisma.inventoryBalance.update({ where: { id: alternativeBefore.id }, data: { quantityAvailable: alternativeBefore.quantityAvailable } });
  }
  const competing = { ...accept, idempotencyKey: randomUUID() };
  const requestsForConsent = [accept, accept, competing];
  const responses = await Promise.all(requestsForConsent.map(input => post(mixed.purchaser, input)));
  const committed = responses.filter(response => response.status === 201);
  assert(committed.length >= 1 && responses.some(response => response.status === 409) && committed.every(response => response.body.eventId === committed[0].body.eventId),
    "Concurrent replacement decisions produced multiple applied events");
  const winner = requestsForConsent[responses.indexOf(committed[0])];
  assert((await post(mixed.purchaser, winner)).body.eventId === committed[0].body.eventId, "Replacement acceptance did not replay after commit");
  const accepted = await read(mixed);
  const alternative = accepted.order.items.find(line => line.offerId === replacementOffer.offerId);
  const original = accepted.order.items.find(line => line.id === mixed.item.id);
  const debits = await prisma.inventoryReservation.findMany({ where: footprint });
  assert(accepted.pickupDefectWait.status === "STOCK_SECURED" && alternative?.acceptedQuantity.eq(1) && alternative.replacementForItemId === original?.id && original?.acceptedQuantity.eq(2) &&
    debits.length === 1 && debits[0].supplierOrderItemId === alternative.id && debits[0].inventoryLotId === replacementOffer.lotId &&
    (await stockAt(mixed.balanceId)).quantityAvailable.eq(originalBefore.quantityAvailable) &&
    (await stockAt(replacementOffer.balanceId)).quantityAvailable.eq(alternativeBefore.quantityAvailable.minus(1)), "Replacement composition or stock is incorrect");
  assert((await readShipment(oldShipment)).status === "CANCELLED", "Obsolete shipment still eligible for handoff");
  await reject(() => pickupShipment(mixed, 3), 409, "Obsolete original quantity can be replanned");
  const shipment = await logistics.createShipment(mixed.order.id, { warehouseId: mixed.item.warehouseId, method: "PICKUP", recipientName: "Synthetic replacement recipient",
    items: [{ supplierOrderItemId: original.id, quantity: "2" }, { supplierOrderItemId: alternative.id, quantity: "1" }], fulfillmentSteps: [] }, supplierContext);
  await send(shipment);
  await execute(mixed, { action: "RECEIVE_SHIPMENT", shipmentId: shipment.id, items: shipment.items.map(item => ({ shipmentItemId: item.id, deliveredQuantity: item.quantity.toString() })) }, mixed.buyerContext);
  const complete = await read(mixed);
  assert(complete.status === "DELIVERED" && complete.invoiceDocumentId === mixed.invoiceId && complete.returns.length === 0 &&
    JSON.stringify(complete.order.agreedProposalSnapshot) === JSON.stringify(beforeReplacement.order.agreedProposalSnapshot) &&
    complete.paymentSummary.confirmedAmountMinor === beforeReplacement.paymentSummary.confirmedAmountMinor && complete.paymentSummary.remainingAmountMinor === "0" &&
    complete.paymentSummary.overpaidAmountMinor === "0", "Replacement rewrote the invoice, agreement or bank transfer");
  const reordered = await execute(mixed, { action: "REORDER" }, mixed.buyerContext);
  const reorderedCart = await prisma.cart.findUniqueOrThrow({ where: { id: reordered.cartId }, include: { items: true } });
  assert(reorderedCart.items.length === 2 && reorderedCart.items.find(item => item.offerId === replacementOffer.offerId)?.quantity.eq(1) &&
    reorderedCart.items.find(item => item.offerId === original.offerId)?.quantity.eq(2), "Reorder omitted the approved replacement or restored the defective unit");
  console.log("P08 T11 replacement: different offer, price and stock revalidation, lot traceability, tenant roles, concurrent consent, 2+1 receipt and unchanged invoice PASS");
}

async function verifyPickupReplacementExpiry({ prisma, read, createReplacementPickup, pickupShipment, prepare, transit, command,
  supplierContext, replacementOffer, request, reject, assert }) {
  const { OrderProposalTimersService } = require("../../apps/api/dist/src/modules/commerce/order-proposal-timers.service.js");
  const timer = new OrderProposalTimersService(prisma);
  const paid = await createReplacementPickup(69);
  const shipment = await pickupShipment(paid, 3);
  await prepare(shipment);
  const orderId = paid.order.id, where = { supplierOrderId: orderId };
  const path = `/supplier-orders/${orderId}/workflow`;
  const seller = { userId: supplierContext.actorId, organizationId: supplierContext.organizationId };
  const post = (identity, body) => request(path, { method: "POST", identity, body });
  const original = await read(paid);
  const originalStock = await prisma.inventoryBalance.findUniqueOrThrow({ where: { id: paid.balanceId } });
  const alternateStock = await prisma.inventoryBalance.findUniqueOrThrow({ where: { id: replacementOffer.balanceId } });
  const proposal = { action: "PROPOSE_PICKUP_DEFECT_REPLACEMENT", orderItemId: paid.item.id, replacementOfferId: replacementOffer.offerId,
    reason: "Synthetic expired replacement", readyAt: new Date(Date.now() + 72 * 3_600_000).toISOString() };
  const publishedAfter = Date.now();
  assert((await post(seller, await command(paid, proposal))).status === 201, "Expiry fixture did not publish a replacement");
  const active = await read(paid);
  const first = active.pickupDefectWait.replacementResponse;
  const deadline = Date.parse(first.deadlineAt);
  assert(first.revision === 1 && deadline >= publishedAfter + 86_400_000 && deadline <= Date.now() + 86_400_000, "Replacement response window is not 24 continuous hours");
  const tickets = () => prisma.supportTicket.findMany({ where: { number: { startsWith: `PICKUP-REPLACEMENT-${orderId}-` } } });
  await timer.processPickupReplacement(orderId, new Date(deadline - 1));
  assert((await tickets()).length === 0 && (await read(paid)).pickupDefectWait.status === "PROPOSED", "Replacement expired before its deadline");

  // Make the API clock reach the same boundary as the timer without requiring wall-clock waits.
  const elapsedDeadline = new Date(Date.now() - 1000);
  await prisma.pickupDefectWait.update({ where, data: { replacementDeadlineAt: elapsedDeadline } });
  const decide = await command(paid, { action: "DECIDE_PICKUP_DEFECT_REPLACEMENT", revision: 1, accepted: true });
  const failingDb = { $transaction: callback => prisma.$transaction(tx => callback(new Proxy(tx, { get(target, key) {
    if (key === "supportLink") return { create() { throw new Error("Synthetic expiry link failure"); } };
    return Reflect.get(target, key);
  } }))) };
  let rolledBack;
  try { await new OrderProposalTimersService(failingDb).processPickupReplacement(orderId, elapsedDeadline); }
  catch (error) { rolledBack = error.message; }
  assert(rolledBack === "Synthetic expiry link failure" && (await tickets()).length === 0 && (await read(paid)).version === active.version &&
    (await read(paid)).pickupDefectWait.status === "PROPOSED", "Failed expiry persisted a partial operator task or updated the order");

  const [late] = await Promise.all([post(paid.purchaser, decide), timer.processPickupReplacement(orderId, elapsedDeadline),
    new OrderProposalTimersService(prisma).processPickupReplacement(orderId, new Date(+elapsedDeadline + 1))]);
  assert(late.status === 409, "Clinic accepted an expired proposal concurrently with the worker");
  await timer.tick(new Date());
  const [ticket, duplicate] = await tickets();
  assert(ticket?.status === "OPEN" && !duplicate && ticket.category === "PICKUP_REPLACEMENT_EXPIRED" &&
    await prisma.supportLink.count({ where: { ticketId: ticket.id, entityId: orderId } }) === 1 &&
    await prisma.outboxEvent.count({ where: { aggregateId: ticket.id, eventType: "SupportTicketCreated" } }) === 1,
    "Expiry/restart did not retain a single linked operator task");
  assert(await prisma.notification.count({ where: { aggregateId: orderId, eventType: "PickupDefectReplacementExpired" } }) === 2,
    "Expiry did not notify both parties exactly once");
  const expired = await read(paid);
  assert(expired.pickupDefectWait.status === "EXPIRED" && expired.version === active.version + 1 && expired.status === original.status &&
    expired.paymentStatus === "PAID" && expired.invoiceDocumentId === paid.invoiceId && expired.returns.length === 0 &&
    expired.paymentSummary.confirmedAmountMinor === "450000" && expired.order.items.length === 1 && expired.order.items[0].acceptedQuantity.eq(3) &&
    JSON.stringify(expired.order.agreedProposalSnapshot) === JSON.stringify(original.order.agreedProposalSnapshot), "Expiry changed the paid order");
  assert((await prisma.inventoryBalance.findUniqueOrThrow({ where: { id: paid.balanceId } })).quantityAvailable.eq(originalStock.quantityAvailable) &&
    (await prisma.inventoryBalance.findUniqueOrThrow({ where: { id: replacementOffer.balanceId } })).quantityAvailable.eq(alternateStock.quantityAvailable), "Expiry changed stock");
  await reject(() => transit(shipment, "DISPATCHED"), 409, "Expiry released paid pickup handoff");

  const republish = await command(paid, { ...proposal, reason: "Synthetic fresh replacement after expiry" });
  const fresh = await post(seller, republish);
  assert(fresh.status === 201 && (await post(seller, republish)).body.eventId === fresh.body.eventId, "Supplier could not recheck and republish after expiry");
  const next = (await read(paid)).pickupDefectWait;
  assert(next.status === "PROPOSED" && next.replacementResponse.revision === 2 && Date.parse(next.replacementResponse.deadlineAt) > +elapsedDeadline,
    "Republished offer did not get a fresh response window");
  assert((await post(paid.purchaser, await command(paid, { action: "DECIDE_PICKUP_DEFECT_REPLACEMENT", revision: 1, accepted: true }))).status === 409,
    "Stale replacement revision accepted against the new order version");
  const agreeNew = await command(paid, { action: "DECIDE_PICKUP_DEFECT_REPLACEMENT", revision: 2, accepted: true });
  assert((await post(paid.purchaser, agreeNew)).status === 201, "Clinic could not accept the new replacement version");
  await timer.processPickupReplacement(orderId, new Date(next.replacementResponse.deadlineAt));
  assert((await read(paid)).pickupDefectWait.status === "STOCK_SECURED" && (await tickets()).length === 1,
    "Timer changed an accepted replacement or opened a ticket for version 2");
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: orderId, action: "order.pickup_replacement.expired" } });
  assert(audit.after.revision === 1 && audit.after.replacement.offerId === replacementOffer.offerId, "Republishing lost the expired terms");
  console.log("P08 14A expiry: 24 h, boundary, rollback, concurrent/late consent, one operator case, paid hold, versioned republication PASS");
}

async function verifyExpiredPickupReduction({ prisma, read, createReplacementPickup, pickupShipment, prepare, send, readShipment,
  transit, command, supplierContext, replacementOffer, request, execute, refund, proof, reject, assert, buyer, workflow }) {
  const { OrderProposalTimersService } = require("../../apps/api/dist/src/modules/commerce/order-proposal-timers.service.js");
  const timer = new OrderProposalTimersService(prisma);
  const seller = { userId: supplierContext.actorId, organizationId: supplierContext.organizationId };
  const { orderWorkflowCommandSchema } = require("@marketplace/schemas");
  for (const [index, accepted] of [[70, true], [60, false]]) {
    const paid = await createReplacementPickup(index);
    const orderId = paid.order.id;
    const where = { supplierOrderId: orderId };
    const post = (identity, body) => request(`/supplier-orders/${orderId}/workflow`, { method: "POST", identity, body });
    const original = await pickupShipment(paid, 3);
    await prepare(original);
    const originalStock = () => prisma.inventoryBalance.findUniqueOrThrow({ where: { id: paid.balanceId } });
    const alternateStock = () => prisma.inventoryBalance.findUniqueOrThrow({ where: { id: replacementOffer.balanceId } });
    const [before, alternateBefore] = await Promise.all([originalStock(), alternateStock()]);
    const replacement = { action: "PROPOSE_PICKUP_DEFECT_REPLACEMENT", orderItemId: paid.item.id, replacementOfferId: replacementOffer.offerId,
      reason: "Synthetic replacement to expire", readyAt: new Date(Date.now() + 72 * 3_600_000).toISOString() };
    const proposed = await post(seller, await command(paid, replacement));
    assert(proposed.status === 201, "Could not publish the replacement before switching to reduction");
    const reduce = { action: "PROPOSE_PICKUP_DEFECT_REDUCTION", reason: "Synthetic no substitute stock", items: [{ orderItemId: paid.item.id, quantity: "1" }] };
    assert((await post(seller, await command(paid, reduce))).status === 409, "Reduction bypassed the live replacement");
    const deadline = new Date((await read(paid)).pickupDefectWait.replacementResponse.deadlineAt);
    await timer.processPickupReplacement(orderId, deadline);
    const expired = (await read(paid)).pickupDefectWait;
    assert(expired.status === "EXPIRED", "Reduction fixture did not expire at the response deadline");
    const entry = await command(paid, reduce);
    assert((await post(paid.purchaser, entry)).status === 403, "Clinic published a supplier reduction");
    assert((await post(seller, { ...entry, items: [{ orderItemId: paid.item.id, quantity: "2" }] })).status === 409,
      "Reduction may not change the quantity from the expired replacement");
    assert((await post(seller, { ...entry, items: [{ orderItemId: randomUUID(), quantity: "1" }] })).status === 409,
      "Reduction may not change the line from the expired replacement");

    const [first, duplicate] = await Promise.all([post(seller, entry), post(seller, entry)]);
    assert(first.status === 201 && duplicate.status === 201 && first.body.eventId === duplicate.body.eventId, "Reduction request did not replay exactly once");
    const pending = await read(paid);
    const record = pending.returns[0];
    assert(pending.returns.length === 1 && record.kind === "PICKUP_DEFECT" && record.status === "REQUESTED" && record.amountMinor.eq(150000) &&
      record.items[0].previousQuantity === "3" && record.items[0].remainingQuantity === "2" && pending.order.items[0].acceptedQuantity.eq(3) &&
      pending.pickupDefectWait.status === "SUPERSEDED_BY_REDUCTION" && JSON.stringify(pending.pickupDefectWait.replacement) === JSON.stringify(expired.replacement),
    "Transition lost the expired terms or changed paid composition before clinic consent");
    assert((await post(seller, await command(paid, replacement))).status === 409, "Expired replacement could be reopened over a reduction");
    await reject(() => transit(original, "DISPATCHED"), 409, "Handoff opened while clinic decision pending");
    await reject(() => execute(paid, { action: "SEND_MANUAL_REFUND", returnId: record.id, documentId: randomUUID() }), 409, "Refund allowed before clinic consent");
    const choose = { action: "DECIDE_PICKUP_DEFECT_REDUCTION", returnId: record.id, accepted };
    const decision = await command(paid, choose);
    assert((await post(seller, decision)).status === 403, "Supplier agreed on behalf of the clinic");
    const agreedAt = new Date("2026-10-23T12:00:00.000Z");
    const parsedDecision = orderWorkflowCommandSchema.parse(decision);
    const [decided, simultaneous] = await Promise.all([parsedDecision, parsedDecision].map(input => workflow.execute(orderId, input, paid.buyerContext, agreedAt)));
    const replay = await post(paid.purchaser, decision);
    assert(replay.status === 201 && decided.eventId === simultaneous.eventId && decided.eventId === replay.body.eventId, "Clinic reduction decision was duplicated");
    if (accepted) {
      const due = new Date("2026-10-27T13:00:00.000Z");
      for (const identity of [paid.purchaser, seller]) {
        const result = await request(`/supplier-orders/${orderId}/workflow`, { identity });
        assert(result.status === 200 && result.body.returns.length === 1 && result.body.returns[0].refundDueAt === due.toISOString() &&
          result.body.returns[0].refundEscalatedAt === null, "T14: expected one stable Tuesday 18:00 UTC+5 deadline in each cabinet");
      }
      console.log("P08 T14: Friday agreement, Monday holiday transfer, Tuesday 18:00 stored and stable on replay PASS");
      assert((await readShipment(original)).status === "CANCELLED", "Original plan of three units was not invalidated");
      await reject(() => pickupShipment(paid, 3), 409, "Can plan three units after pilot reduction");
      const remaining = await pickupShipment(paid, 2);
      await send(remaining);
      await execute(paid, { action: "RECEIVE_SHIPMENT", shipmentId: remaining.id,
        items: [{ shipmentItemId: remaining.items[0].id, deliveredQuantity: "2" }] }, paid.buyerContext);
      const dispute = { action: "REPORT_MANUAL_REFUND_NOT_RECEIVED", returnId: record.id };
      assert((await post(paid.purchaser, await command(paid, dispute))).status === 409, "Dispute reported before supplier sent money");
      await timer.processManualRefund(orderId, record.id, due);
      await refund(paid, record, async doc => {
        await timer.processManualRefund(orderId, record.id, new Date(+due + 1));
        const sent = (await read(paid)).returns[0];
        assert(+sent.refundSentAt === +due && sent.refundEscalatedAt === null &&
          await prisma.supportTicket.count({ where: { number: `MANUAL-REFUND-DUE-${record.id}` } }) === 0, "T16: proof at the deadline created an escalation");
        await verifyRefundDispute({ prisma, read, command, request, post, paid, seller, buyer, dispute, doc, assert });
      }, due);
      assert((await post(paid.purchaser, await command(paid, dispute))).status === 409, "Dispute opened after buyer confirmed receipt");
      const proofAgain = await proof(paid, "150000", supplierContext.organizationId);
      await reject(() => execute(paid, { action: "SEND_MANUAL_REFUND", returnId: record.id, documentId: proofAgain.id }), 409, "A second refund can be started for a settled reduction");
      const final = await read(paid);
      assert(final.status === "DELIVERED" && final.order.items[0].acceptedQuantity.eq(2) && final.order.subtotalAmountMinor.eq(300000) &&
        final.invoiceDocumentId === paid.invoiceId && final.paymentSummary.confirmedAmountMinor === "450000" && final.paymentSummary.overpaidAmountMinor === "0" &&
        final.returns.length === 1 && final.returns[0].status === "REFUND_RECEIVED", "Successful recovery lost order or refund evidence");
    } else {
      const declined = await read(paid);
      assert(declined.returns[0].status === "DEFECT_PROPOSAL_DECLINED" && declined.order.items[0].acceptedQuantity.eq(3) && declined.paymentStatus === "PAID",
        "Refusal changed the original paid order");
      await reject(() => transit(original, "DISPATCHED"), 409, "Declined reduction released the hold");
      await reject(() => execute(paid, { action: "SEND_MANUAL_REFUND", returnId: record.id, documentId: randomUUID() }), 409, "Refusal allowed a refund");
    }
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: orderId, action: "order.pickup_replacement.superseded_by_reduction" } });
    const [after, alternateAfter] = await Promise.all([originalStock(), alternateStock()]);
    assert(audit.after.returnId === record.id && audit.after.expiredRevision === 1 && after.quantityOnHand.eq(before.quantityOnHand) &&
      after.quantityAvailable.eq(before.quantityAvailable) && alternateAfter.quantityAvailable.eq(alternateBefore.quantityAvailable) &&
      await prisma.supportTicket.count({ where: { number: { startsWith: `PICKUP-REPLACEMENT-${orderId}-` } } }) === 1 &&
      await prisma.inventoryReservation.count({ where: { referenceType: "PICKUP_DEFECT_REPLACEMENT", referenceId: orderId } }) === 0,
    "Recovery changed stock, duplicated the existing operator ticket or lost the link to the expired offer");
  }
  const late = await createReplacementPickup(57);
  const proposal = { action: "PROPOSE_PICKUP_DEFECT_REDUCTION", reason: "Synthetic late refund deadline", items: [{ orderItemId: late.item.id, quantity: "1" }] };
  await workflow.execute(late.order.id, await command(late, proposal), supplierContext);
  const lateReturn = (await read(late)).returns[0];
  const date = new Date("2026-12-11T11:00:00.000Z");
  await workflow.execute(late.order.id, await command(late, { action: "DECIDE_PICKUP_DEFECT_REDUCTION", returnId: lateReturn.id, accepted: true }), late.buyerContext, date);
  await verifyLateRefund({ prisma, workflow, timer, late, lateReturn, command, read, proof, supplierContext, assert });
  console.log("P08 expired replacement to reduction: exact defect, continuous hold, clinic consent/refusal, two units issued and 1500 KZT refunded once PASS");
}

async function verifyLateRefund({ prisma, workflow, timer, late, lateReturn, command, read, proof, supplierContext, assert }) {
  const orderId = late.order.id;
  const deadline = new Date("2026-12-14T13:00:00.000Z");
  const after = new Date(+deadline + 1);
  const key = { number: `MANUAL-REFUND-DUE-${lateReturn.id}` };
  const notifications = { aggregateId: orderId, eventType: "ManualRefundOverdue" };
  await timer.tick(deadline);
  assert(await prisma.supportTicket.count({ where: key }) === 0, "T16: exact deadline is inclusive");
  await Promise.all([timer.tick(after), timer.processManualRefund(orderId, lateReturn.id, after)]);
  await timer.tick(new Date(+after + 1000));
  const ticket = await prisma.supportTicket.findUniqueOrThrow({ where: key });
  const waiting = await read(late);
  const row = waiting.returns[0];
  assert(+row.refundDueAt === +deadline && +row.refundEscalatedAt === +after && row.status === "AGREED" && !row.refundSentAt && !row.refundReceivedAt &&
    waiting.paymentStatus === "PAID" && waiting.order.items[0].acceptedQuantity.eq(2) && row.amountMinor.eq(150000),
  "T16: escalation changed the deadline, amount or fulfillment");
  const targets = await prisma.notification.findMany({ where: notifications, select: { recipientOrganizationId: true } });
  assert(ticket.status === "OPEN" && ticket.category === "MANUAL_REFUND_OVERDUE" && targets.length === 2 &&
    new Set(targets.map(value => value.recipientOrganizationId)).size === 2 &&
    targets.some(value => value.recipientOrganizationId === supplierContext.organizationId) &&
    targets.some(value => value.recipientOrganizationId === late.purchaser.organizationId) &&
    await prisma.outboxEvent.count({ where: { aggregateId: ticket.id, eventType: "SupportTicketCreated" } }) === 1, "T16: expected one case and both notifications");
  const doc = await proof(late, "150000", supplierContext.organizationId);
  const send = await command(late, { action: "SEND_MANUAL_REFUND", returnId: lateReturn.id, documentId: doc.id });
  await workflow.execute(orderId, send, supplierContext, new Date(+after + 2000));
  await timer.tick(new Date(+after + 3000));
  const sentLate = (await read(late)).returns[0];
  assert(sentLate.status === "REFUND_SENT" && +sentLate.refundDueAt === +deadline && +sentLate.refundEscalatedAt === +after &&
    !sentLate.refundReceivedAt && await prisma.notification.count({ where: notifications }) === 2, "T16: late proof duplicated or closed escalation");
  console.log("P08 T16: inclusive cutoff, concurrent timer/replay, one case and two notifications, late proof stays unconfirmed PASS");
}

async function verifyRefundDispute({ prisma, read, command, request, post, paid, seller, buyer, dispute, doc, assert }) {
  const orderId = paid.order.id;
  const report = await command(paid, dispute);
  const key = { number: `MANUAL-REFUND-${dispute.returnId}` };
  const state = await read(paid);
  assert(!state.returns[0].refundDisputed && !await prisma.supportTicket.findUnique({ where: key }), "Silence opened a dispute");
  assert((await post(buyer, report)).status === 404 && (await post(seller, report)).status === 403, "Another party disputed the clinic refund");
  assert((await post(paid.purchaser, { ...report, returnId: randomUUID() })).status === 409, "Dispute accepted a foreign return ID");

  const failing = new Proxy(prisma, { get(target, key) {
    if (key !== "$transaction") return Reflect.get(target, key);
    return (callback, options) => target.$transaction(tx => callback(new Proxy(tx, { get(client, property) {
      if (property !== "outboxEvent") return Reflect.get(client, property);
      return { create: () => { throw new Error("Synthetic refund dispute outbox failure"); } };
    } })), options);
  } });
  const { OrderWorkflowService } = require("../../apps/api/dist/src/modules/commerce/order-workflow.service.js");
  const { AccessControlService } = require("../../apps/api/dist/src/modules/access-control/access-control.service.js");
  let failure;
  try { await new OrderWorkflowService(failing, new AccessControlService(prisma)).execute(orderId, report, paid.buyerContext); } catch (error) { failure = error; }
  assert(failure?.message === "Synthetic refund dispute outbox failure" && !await prisma.supportTicket.findUnique({ where: key }) &&
    (await read(paid)).version === state.version, "Dispute partially persisted after outbox failure");

  const reports = await Promise.all([post(paid.purchaser, report), post(paid.purchaser, report)]);
  assert(reports.every(value => value.status === 201 && value.body.eventId === reports[0].body.eventId), "Dispute did not replay under concurrency");
  assert((await post(paid.purchaser, await command(paid, dispute))).status === 409, "Fresh key opened a second dispute");
  const ticket = await prisma.supportTicket.findUniqueOrThrow({ where: key });
  const links = await prisma.supportLink.findMany({ where: { ticketId: ticket.id } });
  assert(ticket.category === "MANUAL_REFUND_NOT_RECEIVED" && ticket.status === "OPEN" && ticket.organizationId === paid.purchaser.organizationId &&
    links.length === 2 && links.some(link => link.entityType === "SupplierOrder" && link.entityId === orderId) &&
    links.some(link => link.entityType === "Document" && link.entityId === doc.id) &&
    await prisma.outboxEvent.count({ where: { aggregateType: "SupportTicket", aggregateId: ticket.id, eventType: "SupportTicketCreated" } }) === 1,
  "Expected one operator case with the order and original refund proof");
  for (const identity of [paid.purchaser, seller]) {
    const value = await request(`/supplier-orders/${orderId}/workflow`, { identity });
    const [refund] = value.body.returns;
    assert(value.status === 200 && refund.refundDisputed === true && refund.status === "REFUND_SENT" && refund.refundReceivedAt === null &&
      refund.refundDocumentId === doc.id && refund.amountMinor === "150000" && value.body.paymentStatus === state.paymentStatus &&
      value.body.order.subtotalAmountMinor === state.order.subtotalAmountMinor.toString(), "Dispute changed confirmed money, proof or order");
  }
  console.log("P08 T15 refund dispute: role and tenant boundaries, rollback, single case, proof links, concurrent replay, both parties still unconfirmed PASS");
}
