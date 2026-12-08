import { ConflictException } from "@nestjs/common";

type OrderMoney = { subtotalAmountMinor: { toString(): string }; deliveryAmountMinor?: { toString(): string }; deliveryRecipient?: string;
  proposalState?: string; deliveryValidUntil?: Date | null; paymentStatus?: string };

export function supplierOrderPayableMinor(order: OrderMoney) {
  return (BigInt(order.subtotalAmountMinor.toString()) + (order.deliveryRecipient === "SUPPLIER" ? BigInt(order.deliveryAmountMinor?.toString() ?? "0") : 0n)).toString();
}

export function proposalPaymentIssue(order: OrderMoney, now = new Date()): string | null {
  if (order.proposalState === "NONE") return "Сначала согласуйте способ, стоимость и условия доставки";
  if (["PENDING", "REVIEW_REQUIRED"].includes(order.proposalState ?? "")) return "Сначала согласуйте актуальные условия заказа";
  if (order.proposalState === "AGREED" && order.paymentStatus === "UNPAID" && order.deliveryValidUntil && order.deliveryValidUntil <= now)
    return "Срок окончательной стоимости доставки истёк. Запросите новое предложение поставщика";
  return null;
}

export function assertProposalPaymentAllowed(order: OrderMoney, now = new Date()) {
  const issue = proposalPaymentIssue(order, now);
  if (issue) throw new ConflictException(issue);
}
