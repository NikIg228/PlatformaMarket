import { orderReservationState } from "../inventory/reservation-lifecycle";
import { assertProposalPaymentAllowed } from "../commerce/order-proposal-payment";

type PaymentOrder = Parameters<typeof orderReservationState>[0] & Parameters<typeof assertProposalPaymentAllowed>[0];
export function orderPaymentBlock(order: PaymentOrder): string | null {
  if (!["CONFIRMED", "AWAITING_PAYMENT"].includes(order.status)) return "Оплата доступна после согласования заказа.";
  if (order.paymentStatus !== "UNPAID" || order.paymentAllocation || order.transferClaims.length) return "По заказу уже начата оплата.";
  if (["DUE", "EXPIRED"].includes(orderReservationState(order).status)) return "Срок резерва истёк. Ожидаем актуализацию от поставщика.";
  try { assertProposalPaymentAllowed(order); } catch (error) { return error instanceof Error ? error.message : "Сначала согласуйте изменения заказа."; }
  return null;
}
