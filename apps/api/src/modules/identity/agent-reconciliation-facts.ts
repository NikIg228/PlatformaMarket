import { z } from "zod";
import { Prisma } from "@prisma/client";
import { orderWorkflowCommandSchema, returnLineSchema, type AgentReconciliation } from "@marketplace/schemas";
import { describeAgentWindow, recordedAgentReceiptSchema } from "../onboarding/agent-receipt-window";

type Row = AgentReconciliation["rows"][number];
type Lines = Map<string, Prisma.Decimal>;
export const agentReconciliationOrderSelect = {
  id: true, orderNumber: true, currency: true,
  supplier: { select: { displayName: true, supplierAgentAttribution: { select: { firstReceivedAt: true } } } },
  metricEvents: { where: { kind: "RECEIVED" }, select: { id: true, sourceKey: true, occurredAt: true, goodsAmountMinor: true },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }] },
  workflowEvents: { where: { action: { in: ["RECEIVE_SHIPMENT", "RECEIVE_RETURN_GOODS"] } },
    select: { id: true, details: true, result: true, agentReceiptCorrection: { select: { id: true } } } },
  shipments: { select: { items: { select: { id: true, supplierOrderItemId: true } } } },
  manualReturns: { where: { kind: "GOODS", goodsReceivedAt: { not: null } },
    select: { id: true, goodsReceivedAt: true, itemsSnapshot: true, amountMinor: true } },
} satisfies Prisma.SupplierOrderSelect;
type Order = Prisma.SupplierOrderGetPayload<{ select: typeof agentReconciliationOrderSelect }>;

const versionOfEvent = z.object({ version: z.number().int().positive() });
const zero = new Prisma.Decimal(0);

function add(lines: Lines, id: string, value: Prisma.Decimal) {
  lines.set(id, (lines.get(id) ?? zero).plus(value));
}

function quantity(lines: Lines | null) {
  // Different order lines can have different units of measure.
  return lines?.size === 1 ? lines.values().next().value!.toFixed() : null;
}

function workflowQuantities(order: Order) {
  const itemIds = new Map(order.shipments.flatMap(shipment => shipment.items.map(item => [item.id, item.supplierOrderItemId])));
  const cumulative: Lines = new Map();
  const receipts = new Map<string, { sequence: number; lines: Lines | null }>();
  const returns = new Map<string, number>();
  const events = order.workflowEvents.map(event => ({
    command: orderWorkflowCommandSchema.safeParse({ ...(event.details as object), expectedVersion: 1, idempotencyKey: event.id }),
    version: versionOfEvent.safeParse(event.result),
    exact: recordedAgentReceiptSchema.safeParse(event.details).data?.receiptQuantities,
    id: event.id,
  })).sort((a, b) => (a.version.data?.version ?? 0) - (b.version.data?.version ?? 0));
  let reliable = true;
  for (const event of events) {
    const command = event.command.data;
    const sequence = event.version.data?.version;
    if (!command || !sequence) { reliable = false; continue; }
    if (command.action === "RECEIVE_RETURN_GOODS") returns.set(command.returnId, sequence);
    if (command.action !== "RECEIVE_SHIPMENT") continue;
    const lines: Lines = new Map();
    for (const item of command.items) {
      const itemId = itemIds.get(item.shipmentItemId);
      const delivered = new Prisma.Decimal(item.deliveredQuantity);
      const delta = delivered.minus(cumulative.get(item.shipmentItemId) ?? zero);
      cumulative.set(item.shipmentItemId, delivered);
      if (!itemId || delta.isNegative()) reliable = false;
      else if (delta.gt(0)) add(lines, itemId, delta);
    }
    if (event.exact) {
      const confirmed: Lines = new Map();
      for (const item of event.exact) add(confirmed, item.orderItemId, new Prisma.Decimal(item.quantity));
      receipts.set(`workflow:${event.id}`, { sequence, lines: confirmed.size ? confirmed : null });
    } else {
      receipts.set(`workflow:${event.id}`, { sequence, lines: reliable && lines.size ? lines : null });
    }
  }
  return { receipts, returns };
}

export function agentReconciliationRows(order: Order, from: Date, until: Date, legacyFirstFactAt?: Date): Row[] {
  const first = order.supplier.supplierAgentAttribution?.firstReceivedAt;
  const end = first ? new Date(describeAgentWindow(first, first).windowEndsAt!) : null;
  const workflow = workflowQuantities(order);
  const orderFields = { supplierName: order.supplier.displayName, orderNumber: order.orderNumber, currency: order.currency };
  const corrected = new Set(order.workflowEvents.filter(event => event.agentReceiptCorrection).map(event => `workflow:${event.id}`));
  const receipts = order.metricEvents.map(fact => {
    // Older facts used the transaction start. The first-receipt audit identifies
    // the one order whose first fact can be anchored to the actual receipt time.
    const occurredAt = first && legacyFirstFactAt && +fact.occurredAt === +legacyFirstFactAt && fact.occurredAt < first ? first : fact.occurredAt;
    const invalidated = corrected.has(fact.sourceKey);
    return { ...fact, occurredAt, invalidated, eligible: !invalidated && first && end && occurredAt >= first && occurredAt < end, ...workflow.receipts.get(fact.sourceKey) };
  });
  const rows: Row[] = receipts.filter(receipt => receipt.eligible && receipt.occurredAt >= from && receipt.occurredAt < until)
    .map(receipt => ({
      ...orderFields, id: receipt.id, kind: "RECEIPT", occurredAt: receipt.occurredAt.toISOString(),
      quantity: quantity(receipt.lines ?? null), goodsAmountMinor: receipt.goodsAmountMinor.toFixed(0), receiptMonths: [],
    }));

  const returned: Lines = new Map();
  let unresolvedEarlierReturn = false;
  const returns = order.manualReturns.flatMap(entry => entry.goodsReceivedAt ? [{
    ...entry, occurredAt: entry.goodsReceivedAt, sequence: workflow.returns.get(entry.id),
  }] : []).sort((a, b) => +a.occurredAt - +b.occurredAt || (a.sequence ?? 0) - (b.sequence ?? 0) || a.id.localeCompare(b.id));
  for (const entry of returns) {
    if (entry.occurredAt >= until) break;
    const earlier = receipts.filter(receipt => receipt.occurredAt < entry.occurredAt ||
      (+receipt.occurredAt === +entry.occurredAt && (receipt.sequence ?? 0) < (entry.sequence ?? Infinity)));
    const parsed = z.array(returnLineSchema).min(1).safeParse(entry.itemsSnapshot);
    const lines: Lines = new Map();
    for (const line of parsed.data ?? []) add(lines, line.orderItemId, new Prisma.Decimal(line.quantity));
    const months = new Set<string>();
    let relevant = false;
    let review = unresolvedEarlierReturn || !parsed.success || earlier.some(receipt => !receipt.lines);
    for (const [id, amount] of lines) {
      add(returned, id, amount);
      let received = zero;
      for (const receipt of earlier) {
        const receivedHere = receipt.lines?.get(id);
        if (!receivedHere) continue;
        if (receipt.invalidated) {
          // Preserve a previous return claim for review if its source was corrected.
          relevant = true;
          months.add(receipt.occurredAt.toISOString().slice(0, 7));
        }
        if (!receipt.eligible) { review = true; continue; }
        relevant = true;
        received = received.plus(receivedHere);
        months.add(receipt.occurredAt.toISOString().slice(0, 7));
      }
      if ((returned.get(id) ?? zero).gt(received)) review = true;
    }
    if (!parsed.success) unresolvedEarlierReturn = true;
    if (entry.occurredAt < from || (!relevant && !(review && earlier.some(receipt => receipt.eligible && (!receipt.lines || !parsed.success))))) continue;
    rows.push({
      ...orderFields, id: entry.id, kind: review ? "RETURN_REVIEW" : "RETURN", occurredAt: entry.occurredAt.toISOString(),
      quantity: quantity(parsed.success ? lines : null), goodsAmountMinor: entry.amountMinor.negated().toFixed(0), receiptMonths: [...months].sort(),
    });
  }
  return rows;
}
