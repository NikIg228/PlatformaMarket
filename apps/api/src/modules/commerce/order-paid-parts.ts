import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { closedReturnStatuses, orderPaidPartSchema, type OrderWorkflowCommand } from "@marketplace/schemas";
import { manualInvoiceHoldEnd } from "../inventory/manual-invoice-reservation";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";
import { canUseOrderStock, consumeOrderStock, unpaidOrderStock } from "./manual-order-stock";
import { type CommitmentOrder, correctedCommitmentMinor, returnedLineAmount } from "./order-manual-return";
import { supplierOrderPayableMinor } from "./order-proposal-payment";
import type { Order } from "./order-workflow.service";

type Command = Extract<OrderWorkflowCommand, { action: "PROPOSE_PAID_PART" | "DECIDE_PAID_PART" }>;
type Part = Prisma.OrderPaidPartGetPayload<object>;
type Allocation = { claimId: string; amountMinor: string };

const conflict = (message: string): never => { throw new ConflictException(message); };

function hasSupplierSchedule(snapshot: unknown) {
  const value = snapshot as { proposal?: { delivery?: { method?: string; schedule?: unknown } } } | null;
  return value?.proposal?.delivery?.method === "SUPPLIER" && Boolean(value.proposal.delivery.schedule);
}

export function allocatePaidPart(amount: bigint, receipts: Allocation[], used: Allocation[]) {
  const spent = new Map<string, bigint>();
  for (const { claimId, amountMinor } of used) spent.set(claimId, (spent.get(claimId) ?? 0n) + BigInt(amountMinor));
  const allocations: Allocation[] = [];
  for (const receipt of receipts) {
    if (amount === 0n) break;
    const available = BigInt(receipt.amountMinor) - (spent.get(receipt.claimId) ?? 0n);
    if (available <= 0n) continue;
    const applied = available > amount ? amount : available;
    allocations.push({ claimId: receipt.claimId, amountMinor: applied.toString() });
    amount -= applied;
  }
  if (amount > 0n) conflict("Подтверждённой нераспределённой суммы недостаточно для этой части заказа.");
  return allocations;
}

function receipts(order: Pick<Order, "transferClaims">): Allocation[] {
  return order.transferClaims.filter(claim => claim.status === "CONFIRMED").map(claim => ({
    claimId: claim.id, amountMinor: (claim.correctedAmountMinor ?? claim.receivedAmountMinor ?? claim.amountMinor).toString(),
  }));
}

export function paidPartAvailable(order: Pick<Order, "transferClaims" | "paymentStatus" | "proposalState" | "paymentAllocation" | "status" | "deliveryRecipient" | "manualInvoiceDocumentId" | "manualInvoiceDueAt" | "manualReviewUntil" | "manualReserveReleasedAt" | "agreedProposalSnapshot"> & CommitmentOrder, parts: Part[], now: Date) {
  const holdEnd = manualInvoiceHoldEnd(order);
  const confirmed = receipts(order).reduce((sum, receipt) => sum + BigInt(receipt.amountMinor), 0n);
  const committed = correctedCommitmentMinor(order);
  if (committed && confirmed <= BigInt(committed.toFixed(0))) return false;
  return Boolean(holdEnd && holdEnd > now && !order.manualReserveReleasedAt && order.paymentStatus === "UNPAID" && !order.paymentAllocation && order.proposalState === "AGREED" && order.deliveryRecipient !== "PLATFORMA" && order.deliveryRecipient !== "PLATFORM" && !hasSupplierSchedule(order.agreedProposalSnapshot) &&
    ["AWAITING_PAYMENT", "ASSEMBLING", "READY_TO_SHIP", "SHIPPED", "IN_TRANSIT", "PARTIALLY_FULFILLED"].includes(order.status) &&
    order.transferClaims.every(claim => claim.status === "CONFIRMED") && confirmed > parts.filter(part => part.status === "ACCEPTED").reduce((sum, part) => sum + BigInt(part.amountMinor.toString()), 0n));
}

/** Caller serializes this operation on the supplier order and its stock balances. */
export async function applyPaidPart(tx: Prisma.TransactionClient, order: Order, input: Command, context: SupplierActorContext, now: Date) {
  const parts = await tx.orderPaidPart.findMany({ where: { supplierOrderId: order.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const pending = parts.find(part => part.status === "PENDING");
  if (input.action === "DECIDE_PAID_PART" && (!pending || pending.id !== input.partId)) return conflict("Предложение по оплаченной части уже изменилось.");
  if (input.action === "DECIDE_PAID_PART" && !input.accepted) {
    await tx.orderPaidPart.update({ where: { id: input.partId }, data: { status: "REJECTED", decidedAt: now, decidedById: context.actorId } });
    return "REJECTED";
  }
  if (!paidPartAvailable(order, parts, now) || (!pending && input.action === "DECIDE_PAID_PART") ||
      await tx.orderPaymentReduction.count({ where: { supplierOrderId: order.id, status: "PENDING" } }) ||
      await tx.orderManualReturn.count({ where: { supplierOrderId: order.id, OR: [{ kind: "CANCELLATION", status: { not: "REJECTED" } }, { status: { notIn: closedReturnStatuses } }] } }))
    return conflict("Согласование части доступно после сверки перевода, пока действует резерв и нет открытого изменения или возврата.");

  if (input.action === "PROPOSE_PAID_PART" && pending) return conflict("Клиника ещё рассматривает предложенную часть.");
  if (pending && pending.invoiceDocumentId !== order.manualInvoiceDocumentId) return conflict("Счёт для предложенной части изменился.");
  const savedLines = pending ? orderPaidPartSchema.shape.items.parse(pending.itemsSnapshot) : [];
  const chosen = input.action === "PROPOSE_PAID_PART" ? input.items : savedLines;
  if (new Set(chosen.map(line => line.itemId)).size !== chosen.length) return conflict("Выберите каждую позицию только один раз.");
  const selected = new Map(chosen.map(line => [line.itemId, new Prisma.Decimal(line.quantity)]));
  const remaining = unpaidOrderStock(order);
  for (const gift of order.items.filter(item => item.giftForItemId && item.acceptedQuantity.gt(item.paidPartQuantity))) {
    const parent = remaining.items.find(item => item.id === gift.giftForItemId);
    const giftQuantity = selected.get(gift.id), parentQuantity = parent && selected.get(parent.id);
    if ((giftQuantity || parentQuantity) && (!giftQuantity?.eq(gift.acceptedQuantity.minus(gift.paidPartQuantity)) || !parentQuantity?.eq(parent!.acceptedQuantity)))
      return conflict("Товар по акции и связанный подарок согласуйте вместе в полном оставшемся количестве.");
  }
  const lines = chosen.map(({ itemId, quantity }) => {
    const item = order.items.find(line => line.id === itemId);
    const count = selected.get(itemId)!;
    if (!item || !count.gt(0) || item.paidPartQuantity.plus(count).gt(item.acceptedQuantity)) return conflict("Количество превышает согласованный остаток позиции.");
    return { itemId, quantity, previousQuantity: item.paidPartQuantity.toString(), unitPriceMinor: item.unitPriceMinor.toString(),
      amountMinor: returnedLineAmount(item.totalPriceMinor, item.acceptedQuantity, item.paidPartQuantity, count).toString() };
  });
  const accepted = parts.filter(part => part.status === "ACCEPTED");
  const committed = correctedCommitmentMinor(order);
  const delivery = order.deliveryRecipient === "SUPPLIER" && !accepted.length && !committed?.gt(0) ? BigInt(order.deliveryAmountMinor.toString()) : 0n;
  const amount = lines.reduce((sum, line) => sum + BigInt(line.amountMinor), delivery);
  const allocated = accepted.reduce((sum, part) => sum + BigInt(part.amountMinor.toString()), 0n);
  const used = accepted.flatMap(part => part.allocations as Allocation[]);
  // Superseded approvals no longer allocate cash. Cover the previously handed
  // lines first, then allow only genuinely free receipts to fund this part.
  const carried = committed ? BigInt(committed.toFixed(0)) - allocated : 0n;
  if (carried < 0n) return conflict("Проверьте распределение оплаты по партиям.");
  if (carried) used.push(...allocatePaidPart(carried, receipts(order), used));
  if (amount <= 0n || amount + allocated + carried >= BigInt(supplierOrderPayableMinor(order))) return conflict("Выберите отдельную часть заказа с положительной суммой.");
  const allocations = allocatePaidPart(amount, receipts(order), used);
  if (input.action === "PROPOSE_PAID_PART") {
    await tx.orderPaidPart.create({ data: { supplierOrderId: order.id, invoiceDocumentId: order.manualInvoiceDocumentId!, orderVersion: order.version,
      amountMinor: amount.toString(), deliveryAmountMinor: delivery.toString(), itemsSnapshot: lines, proposedById: context.actorId! } });
    return "PENDING";
  }
  if (!pending!.amountMinor.eq(amount.toString()) || !pending!.deliveryAmountMinor.eq(delivery.toString()) ||
      lines.some((line, index) => { const previous = savedLines[index]; return previous.amountMinor !== line.amountMinor || previous.previousQuantity !== line.previousQuantity || previous.unitPriceMinor !== line.unitPriceMinor; }))
    return conflict("Стоимость или количество предложенной части изменились.");
  if (!await canUseOrderStock(tx, { ...remaining, items: remaining.items.filter(item => selected.has(item.id)) }, now)) {
    await tx.orderPaidPart.update({ where: { id: pending!.id }, data: { status: "STOCK_REVIEW", decidedById: context.actorId, decidedAt: now } });
    return "STOCK_REVIEW";
  }
  await consumeOrderStock(tx, remaining, selected);
  for (const [id, quantity] of selected) await tx.supplierOrderItem.update({ where: { id }, data: { paidPartQuantity: { increment: quantity } } });
  await tx.orderPaidPart.update({ where: { id: pending!.id }, data: { status: "ACCEPTED", allocations, decidedById: context.actorId, decidedAt: now } });
  return "ACCEPTED";
}
