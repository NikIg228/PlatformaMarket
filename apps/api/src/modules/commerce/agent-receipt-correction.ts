import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { describeAgentWindow, lockAgentReceiptWindow, recordedAgentReceiptSchema } from "../onboarding/agent-receipt-window";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";

const receiptAudit = z.object({ orderId: z.uuid(), receivedAt: z.iso.datetime() });

export async function correctAgentReceipt(
  tx: Prisma.TransactionClient,
  supplierId: string,
  sourceReceiptId: string,
  discrepancyId: string,
  context: SupplierActorContext,
) {
  const window = await lockAgentReceiptWindow(tx, supplierId);
  if (!window) return;
  const orderFilter = { supplierOrganizationId: supplierId };
  const [events, metrics, audits] = await Promise.all([
    tx.orderWorkflowEvent.findMany({
      where: { action: "RECEIVE_SHIPMENT", supplierOrder: orderFilter },
      select: { id: true, supplierOrderId: true, createdAt: true, details: true, agentReceiptCorrection: { select: { id: true } } },
    }),
    tx.commerceMetricEvent.findMany({
      where: { kind: "RECEIVED", supplierOrder: orderFilter }, select: { sourceKey: true, occurredAt: true, goodsAmountMinor: true },
    }),
    tx.auditLog.findMany({
      where: { action: "agent.supplier.first_receipt", entityType: "SupplierAgentAttribution", entityId: supplierId },
      select: { after: true, createdAt: true },
    }),
  ]);
  const audited = new Map(audits.flatMap(entry => {
    const fact = receiptAudit.safeParse(entry.after);
    return fact.success ? [[`${fact.data.orderId}:${entry.createdAt.toISOString()}`, new Date(fact.data.receivedAt)] as const] : [];
  }));
  const bySource = new Map(metrics.map(fact => [fact.sourceKey, fact]));
  const receipts = events.flatMap(event => {
    const details = recordedAgentReceiptSchema.safeParse(event.details).data;
    const fact = bySource.get(`workflow:${event.id}`);
    const auditAt = audited.get(`${event.supplierOrderId}:${event.createdAt.toISOString()}`);
    if (!details?.receiptQuantities.length && !auditAt && !fact?.goodsAmountMinor.gt(0)) return [];
    const receivedAt = details?.receiptOccurredAt ? new Date(details.receiptOccurredAt) : auditAt ?? fact?.occurredAt ?? event.createdAt;
    if (receivedAt < window.attributedAt) return [];
    return [{ ...event, receivedAt, amount: fact?.goodsAmountMinor,
      quantity: details?.receiptQuantities.length === 1 ? details.receiptQuantities[0]!.quantity : null }];
  });
  const original = receipts.find(event => event.id === sourceReceiptId);
  if (!original) {
    // A source predating the attribution cannot change this agent's window.
    if (events.some(event => event.id === sourceReceiptId && event.createdAt < window.attributedAt)) return;
    throw new ConflictException("Нет подтверждённого факта получения для агентской корректировки");
  }
  if (original.agentReceiptCorrection) throw new ConflictException("Агентская корректировка этой приёмки уже подтверждена");
  const before = window.firstReceivedAt;
  const included = Boolean(original.amount && before && original.receivedAt >= before &&
    describeAgentWindow(before, original.receivedAt).status === "WINDOW_ACTIVE");
  const correction = await tx.agentReceiptCorrection.create({ data: {
    receiptEventId: original.id, discrepancyId, originalReceiptAt: original.receivedAt, quantity: original.quantity,
    goodsAmountMinor: original.amount ?? "0", includedInReconciliation: included, confirmedAt: new Date(),
  } });
  // New receipts and confirmations of corrections serialize on the attribution.
  // If an earlier unaffected receipt still anchors the window, preserve it.
  const firstValid = before && before < original.receivedAt ? before :
    receipts.reduce<Date | null>((earliest, candidate) =>
      candidate.id !== original.id && !candidate.agentReceiptCorrection && (!earliest || candidate.receivedAt < earliest)
        ? candidate.receivedAt : earliest, null);
  if (firstValid?.getTime() !== before?.getTime()) {
    await tx.supplierAgentAttribution.update({ where: { supplierOrganizationId: supplierId }, data: { firstReceivedAt: firstValid } });
  }
  await tx.auditLog.create({ data: {
    ...context, action: "agent.supplier.receipt_corrected", entityType: "AgentReceiptCorrection", entityId: correction.id,
    before: { firstReceivedAt: before?.toISOString() ?? null },
    after: { firstReceivedAt: firstValid?.toISOString() ?? null, receiptEventId: original.id, discrepancyId },
  } });
}
