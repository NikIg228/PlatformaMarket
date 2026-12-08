import { randomUUID } from "node:crypto";

export async function verifyOrderPaidParts({ prisma, order, item, identity, buyer, outsider, request, assert, balance, reservation, expiry, stockout = false }) {
  const workflow = `/supplier-orders/${order.id}/workflow`, shipments = `/supplier-orders/${order.id}/shipments`;
  const read = async () => (await request(workflow, { identity: buyer })).body;
  const post = (route, who, body) => request(route, { identity: who, method: "POST", body });
  const check = async (route, who, body, status = 201) => {
    const result = await post(route, who, body);
    assert(result.status === status, `Paid part ${route}/${body.action ?? body.status ?? "shipment"}: ${result.status} ${JSON.stringify(result.body)}`);
    return result.body;
  };
  const cmd = async (action, fields) => ({ action, ...fields, expectedVersion: (await read()).version, idempotencyKey: randomUUID() });
  const line = quantity => [{ itemId: item.id, quantity }];
  const plan = quantity => ({ warehouseId: item.warehouseId, method: "PICKUP", recipientName: "Clinic fixture", items: [{ supplierOrderItemId: item.id, quantity }], fulfillmentSteps: [] });
  const report = amountMinor => cmd("REPORT_TRANSFER", { invoiceDocumentId: order.manualInvoiceDocumentId, amountMinor, paidAt: new Date().toISOString() });
  const confirm = async index => cmd("CONFIRM_TRANSFER", { claimId: (await read()).claims[index].id });
  const balanceNow = () => prisma.inventoryBalance.findUniqueOrThrow({ where: { id: balance.id } });
  const reserveNow = () => prisma.inventoryReservation.findUniqueOrThrow({ where: { id: reservation.id } });
  const paidQuantity = async () => (await prisma.supplierOrderItem.findUniqueOrThrow({ where: { id: item.id } })).paidPartQuantity.toString();
  const initial = await balanceNow();
  await check(workflow, buyer, await report("6000000"));
  await check(workflow, identity, await cmd("PROPOSE_PAID_PART", { items: line("6") }), 409);
  await check(workflow, identity, await confirm(0));
  await check(workflow, identity, await cmd("PROPOSE_PAID_PART", { items: line("7") }), 409);
  const create = await cmd("PROPOSE_PAID_PART", { items: line("6") });
  await check(workflow, outsider, create, 404);
  await check(workflow, buyer, create, 403);
  const proposal = await check(workflow, identity, create);
  assert((await check(workflow, identity, create)).eventId === proposal.eventId, "Replayed proposal created an extra workflow event");
  await check(shipments, identity, plan(6), 409);
  const part = (await read()).paidParts[0];
  const accept = await cmd("DECIDE_PAID_PART", { partId: part.id, accepted: true });
  await check(workflow, identity, accept, 403);

  if (stockout) {
    // A warehouse change between proposal and acceptance must preserve the bank fact.
    await prisma.warehouse.update({ where: { id: item.warehouseId }, data: { status: "INACTIVE" } });
    try { await check(workflow, buyer, accept); }
    finally { await prisma.warehouse.update({ where: { id: item.warehouseId }, data: { status: "ACTIVE" } }); }
    const held = await read();
    assert(held.paidParts[0].status === "STOCK_REVIEW" && held.paymentSummary.confirmedAmountMinor === "6000000" && await paidQuantity() === "0", "Stockout lost the bank fact or unlocked stock");
    assert((await reserveNow()).status === "EXPIRED" && await prisma.supportTicket.count({ where: { number: `P1-${order.id}` } }) === 1, "Stockout did not enter operator review");
    await check(workflow, identity, await cmd("DECLARE_LATE_REFUND", { reason: "Нет пригодного товара" }));
    assert((await read()).returns[0].amountMinor === "6000000", "Stockout did not preserve the refund obligation");
    return;
  }

  const trigger = `paid_part_rollback_${process.pid}`;
  await prisma.$executeRawUnsafe(`CREATE FUNCTION "${trigger}"() RETURNS trigger AS $$ BEGIN IF NEW."aggregateId" = '${order.id}' AND NEW."payload"->>'action' = 'DECIDE_PAID_PART' THEN RAISE EXCEPTION 'synthetic allocation rollback'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER "${trigger}" BEFORE INSERT ON "OutboxEvent" FOR EACH ROW EXECUTE FUNCTION "${trigger}"()`);
  try {
    await check(workflow, buyer, accept, 500);
    assert((await read()).paidParts[0].status === "PENDING" && await paidQuantity() === "0" && (await balanceNow()).quantityOnHand.eq(initial.quantityOnHand) && (await reserveNow()).quantity.eq(10), "Allocation rollback left paid stock or a committed part");
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER "${trigger}" ON "OutboxEvent"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION "${trigger}"()`);
  }
  const accepted = await Promise.all([accept, { ...accept, idempotencyKey: randomUUID() }].map(command => post(workflow, buyer, command)));
  assert(accepted.map(value => value.status).sort().join(",") === "201,409", "Concurrent decisions consumed a receipt twice");
  const storedPart = await prisma.orderPaidPart.findUniqueOrThrow({ where: { id: part.id } });
  assert(storedPart.allocations.length === 1 && storedPart.allocations[0].amountMinor === "6000000" && await paidQuantity() === "6" && (await reserveNow()).quantity.eq(4), "Expected one exact allocation and a four-unit reserve");
  await check(workflow, identity, await cmd("PROPOSE_PAID_PART", { items: line("1") }), 409);
  await check(shipments, identity, plan(7), 409);
  const shipmentRace = await Promise.all([post(shipments, identity, plan(6)), post(shipments, identity, plan(6))]);
  assert(shipmentRace.map(value => value.status).sort().join(",") === "201,409", "Concurrent shipment planning exceeded paid quantity");
  let shipment = shipmentRace.find(value => value.status === 201).body;
  const transition = async status => { shipment = await check(`/shipments/${shipment.id}/transitions`, identity, { status, version: shipment.version }); };
  for (const status of ["PLANNED", "PACKING", "READY"]) await transition(status);
  const handoff = { status: "DISPATCHED", version: shipment.version };
  const cancel = await cmd("REQUEST_RETURN", { kind: "CANCELLATION", items: [], reason: "Проверка гонки выдачи и отмены" });
  const [sent, cancelled] = await Promise.all([post(`/shipments/${shipment.id}/transitions`, identity, handoff), post(workflow, buyer, cancel)]);
  assert([sent.status, cancelled.status].sort().join(",") === "201,409", "Shipment and a cancellation request both passed or both failed");
  if (sent.status === 201) shipment = sent.body;
  else {
    await check(`/shipments/${shipment.id}/transitions`, identity, handoff, 409);
    const cancellation = (await read()).returns.find(value => value.status === "REQUESTED");
    await check(workflow, identity, await cmd("DECIDE_RETURN", { returnId: cancellation.id, accepted: false, reason: "Продолжаем согласованную выдачу" }));
    await transition("DISPATCHED");
  }
  const receipt = amount => cmd("RECEIVE_SHIPMENT", { shipmentId: shipment.id, items: [{ shipmentItemId: shipment.items[0].id, deliveredQuantity: amount }] });
  await check(workflow, buyer, await receipt("7"), 409);
  await check(workflow, buyer, await receipt("6"));
  const progress = await read();
  const accrual = await prisma.commerceMetricEvent.findFirstOrThrow({ where: { supplierOrderId: order.id, kind: "RECEIVED" } });
  assert(progress.status === "PARTIALLY_FULFILLED" && progress.paymentStatus === "UNPAID" && progress.paymentSummary.remainingAmountMinor === "4000000" && accrual.goodsAmountMinor.eq(6000000) && accrual.commissionAmountMinor.eq(600000), "Partial receipt closed the whole order or accrued an incorrect base");
  await check(shipments, identity, plan(1), 409);

  if (expiry) {
    const due = new Date(Date.now() - 1000);
    await prisma.supplierOrder.update({ where: { id: order.id }, data: { manualInvoiceDueAt: due, manualReviewUntil: due } });
    assert(await expiry.expireOrder(order.id, new Date()), "Remainder did not expire after shipment of the paid part");
    await check(workflow, identity, await cmd("RECORD_LATE_TRANSFER", { bankReference: "TEST-P06-REMAINDER", paidAt: new Date().toISOString(), receivedAmountMinor: "4000000" }));
    await check(workflow, identity, await cmd("DECLARE_LATE_REFUND", { reason: "Истёк резерв остатка" }));
    const late = await read();
    assert(late.status === "PARTIALLY_FULFILLED" && late.paymentStatus === "UNPAID" && late.returns.find(value => value.kind === "UNALLOCATED_TRANSFER")?.amountMinor === "4000000" && (await reserveNow()).status === "EXPIRED" && (await balanceNow()).quantityOnHand.eq(initial.quantityOnHand.minus(6)), "Expiry or refund altered the part that was already fulfilled");
  } else {
    await check(workflow, buyer, await report("4000000"));
    await check(workflow, identity, await confirm(1));
    const toppedUp = await read();
    assert(toppedUp.paymentStatus === "PAID" && toppedUp.status === "PARTIALLY_FULFILLED" && (await balanceNow()).quantityOnHand.eq(initial.quantityOnHand.minus(10)), "Top-up consumed previously allocated stock twice or lost fulfillment progress");
    shipment = await check(shipments, identity, plan(4));
    for (const status of ["PLANNED", "PACKING", "READY", "DISPATCHED"]) await transition(status);
    await check(workflow, buyer, await receipt("4"));
    assert((await read()).status === "DELIVERED", "Full order did not close after the remaining four units were paid and received");
  }
}
