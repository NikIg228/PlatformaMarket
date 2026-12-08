import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { OrderProposalDraft, OrderProposalMoney } from "@marketplace/schemas";
import { calculateLineTotal } from "./commerce-rules";

export const proposalLifetimeMs = 24 * 60 * 60_000;
export const proposalReminderAfterMs = 12 * 60 * 60_000;
const maximumMinor = 10n ** 20n - 1n;

export function proposalMoney(draft: OrderProposalDraft, currency: string, carrierAmountMinor?: string): OrderProposalMoney {
  const goods = draft.lines.reduce((sum, line) => sum + BigInt(calculateLineTotal(line.unitPriceMinor, line.quantity).toFixed(0)), 0n);
  const delivery = draft.delivery.method === "PICKUP" ? 0n : draft.delivery.method === "SUPPLIER" ? BigInt(draft.delivery.amountMinor)
    : carrierAmountMinor === undefined ? null : BigInt(carrierAmountMinor);
  if (delivery === null) throw new ConflictException("Окончательная стоимость доставки перевозчиком ещё не подтверждена");
  if (goods <= 0n || goods > maximumMinor || delivery < 0n || goods + delivery > maximumMinor)
    throw new ConflictException("Сумма предложения вне допустимого диапазона");
  return { currency, goodsAmountMinor: goods.toString(), deliveryAmountMinor: delivery.toString(), totalAmountMinor: (goods + delivery).toString(),
    deliveryRecipient: draft.delivery.method === "PICKUP" ? "NONE" : draft.delivery.method };
}

export function proposalFingerprint(draft: OrderProposalDraft) {
  const identity = (line: OrderProposalDraft["lines"][number]) => line.sourceItemId ?? `${line.offerId}:${line.warehouseId}`;
  return JSON.stringify({
    ...draft,
    lines: draft.lines.map(({ lineId: _lineId, giftForLineId, ...line }) => ({ ...line, quantity: new Prisma.Decimal(line.quantity).toString(),
      giftForLineId: giftForLineId ? identity(draft.lines.find(parent => parent.lineId === giftForLineId)!) : null }))
      .sort((a, b) => identity(a as OrderProposalDraft["lines"][number]).localeCompare(identity(b as OrderProposalDraft["lines"][number]))),
  });
}

export function assertProposalActive(proposal: { status: string; expiresAt: Date; id: string }, activeId: string | null, now: Date) {
  if (proposal.id !== activeId || proposal.status !== "PENDING") throw new ConflictException("Предложение заменено или уже рассмотрено. Обновите заказ");
  if (now >= proposal.expiresAt) throw new ConflictException("Срок предложения истёк. Поставщик должен повторно проверить условия");
}

export function proposalReminderDue(proposal: { status: string; issuedAt: Date; expiresAt: Date; remindedAt: Date | null }, now: Date, timeZone = "Asia/Almaty") {
  if (proposal.status !== "PENDING" || proposal.remindedAt || now >= proposal.expiresAt || now.getTime() < proposal.issuedAt.getTime() + proposalReminderAfterMs) return false;
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now));
  return hour >= 9 && hour < 20;
}

export function assertProposalUnpaid(order: { status: string; paymentStatus: string; paymentAllocation: unknown; transferClaims: unknown[]; shipments: unknown[] }, checkoutPaymentIntent: unknown) {
  if (!["AWAITING_CONFIRMATION", "PARTIALLY_CONFIRMED", "CONFIRMED", "AWAITING_PAYMENT"].includes(order.status) || order.paymentStatus !== "UNPAID" ||
    order.paymentAllocation || checkoutPaymentIntent || order.transferClaims.length || order.shipments.length)
    throw new ConflictException("Заказ уже оплачен, обрабатывается платёж или началось исполнение. Сначала уточните результат");
}
