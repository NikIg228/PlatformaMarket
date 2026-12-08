import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { agentReconciliationRows } from "./agent-reconciliation-facts";

const date = (value: string) => new Date(value);
const november = date("2026-11-01");
const december = date("2026-12-01");
const january = date("2027-01-01");
const major = (value: number) => new Prisma.Decimal(value * 100);

function fixture(first = "2026-11-10", second = "2026-11-20", exactFirstQuantity?: string) {
  const firstId = randomUUID();
  const secondId = randomUUID();
  const returnId = randomUUID();
  const shipmentItemId = randomUUID();
  const itemId = randomUUID();
  const shipmentId = randomUUID();
  const receipt = (id: string, version: number, deliveredQuantity: string, exactQuantity?: string) => ({
    id, result: { version }, details: {
      action: "RECEIVE_SHIPMENT", shipmentId, items: [{ shipmentItemId, deliveredQuantity }],
      ...(exactQuantity === undefined ? {} : { receiptQuantities: [{ orderItemId: itemId, quantity: exactQuantity }] }),
    },
    agentReceiptCorrection: null as { id: string } | null,
  });
  return {
    id: randomUUID(), orderNumber: "TEST", currency: "KZT",
    supplier: { displayName: "Учебный поставщик", supplierAgentAttribution: { firstReceivedAt: date(first) } },
    metricEvents: [
      { id: randomUUID(), sourceKey: `workflow:${firstId}`, occurredAt: date(first), goodsAmountMinor: major(80_000) },
      { id: randomUUID(), sourceKey: `workflow:${secondId}`, occurredAt: date(second), goodsAmountMinor: major(20_000) },
    ],
    workflowEvents: [receipt(secondId, 3, "10"), receipt(firstId, 2, "8", exactFirstQuantity), {
      id: randomUUID(), result: { version: 5 }, details: { action: "RECEIVE_RETURN_GOODS", returnId },
      agentReceiptCorrection: null,
    }],
    shipments: [{ items: [{ id: shipmentItemId, supplierOrderItemId: itemId }] }],
    manualReturns: [{ id: returnId, goodsReceivedAt: date("2026-12-04"), amountMinor: major(10_000),
      itemsSnapshot: [{ orderItemId: itemId, quantity: "1", condition: "Упаковка целая" }] }],
  };
}

describe("agent reconciliation facts", () => {
  it("uses incremental receipt quantities and shows the later confirmed return in its own month", () => {
    const order = fixture();
    expect(agentReconciliationRows(order, november, december)).toMatchObject([
      { kind: "RECEIPT", quantity: "8", goodsAmountMinor: "8000000" },
      { kind: "RECEIPT", quantity: "2", goodsAmountMinor: "2000000" },
    ]);
    expect(agentReconciliationRows(order, december, january)).toMatchObject([
      { kind: "RETURN", quantity: "1", goodsAmountMinor: "-1000000", receiptMonths: ["2026-11"] },
    ]);
  });

  it("leaves a return spanning the exact end of the 90-day window for review", () => {
    const order = fixture("2026-09-01", "2026-11-30");
    expect(agentReconciliationRows(order, november, december)).toEqual([]);
    expect(agentReconciliationRows(order, december, january)).toMatchObject([
      { kind: "RETURN_REVIEW", quantity: "1", receiptMonths: ["2026-09"] },
    ]);
  });

  it("anchors a historic first transaction only with its existing receipt evidence", () => {
    const order = fixture();
    order.metricEvents[0] = { ...order.metricEvents[0]!, occurredAt: date("2026-11-09T23:59:59.999Z") };
    expect(agentReconciliationRows(order, november, december)).toHaveLength(1);
    expect(agentReconciliationRows(order, november, december, order.metricEvents[0]!.occurredAt)).toHaveLength(2);
  });

  it("does not guess quantities or return attribution for imported history", () => {
    const order = fixture();
    order.workflowEvents = [];
    expect(agentReconciliationRows(order, november, december)).toMatchObject([{ quantity: null }, { quantity: null }]);
    expect(agentReconciliationRows(order, december, january)).toMatchObject([{ kind: "RETURN_REVIEW", receiptMonths: [] }]);
  });

  it("uses the buyer's recorded delta when transport already reported some units", () => {
    const order = fixture(undefined, undefined, "3");
    expect(agentReconciliationRows(order, november, december)).toMatchObject([{ quantity: "3" }, { quantity: "2" }]);
  });

  it("does not project an invalid receipt again and leaves its prior return for review", () => {
    const order = fixture();
    const first = order.workflowEvents[1]!;
    first.agentReceiptCorrection = { id: randomUUID() };
    expect(agentReconciliationRows(order, november, december)).toMatchObject([
      { kind: "RECEIPT", quantity: "2", goodsAmountMinor: "2000000" },
    ]);
    expect(agentReconciliationRows(order, december, january)).toMatchObject([{ kind: "RETURN_REVIEW", receiptMonths: ["2026-11"] }]);
  });
});
