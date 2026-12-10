import { describe, expect, it } from "vitest";
import type { OrderWorkflowResponse } from "@marketplace/schemas";
import { orderItemCount, orderOverview, orderPaymentPresentation } from "./order-presentation";
const data = (status: string, changes = {}) => ({ status, paymentStatus: "UNPAID", order: { items: [] }, claims: [], events: [], invoiceDocumentId: null, ...changes } as unknown as OrderWorkflowResponse);
describe("order presentation invariants", () => {
  it("never promises payment or fulfillment after cancellation", () => {
    const result = orderOverview(data("CANCELLED"), true);
    expect(result.title).toBe("Заказ отменён"); expect(result.action).toBeNull(); expect(result.payment.label).toBe("Оплата не требуется");
    expect(result.steps.every(step => step.state === "stopped")).toBe(true);
  });
  it("keeps transfer claims separate from received payment", () => {
    expect(orderPaymentPresentation({ status: "AWAITING_PAYMENT", paymentStatus: "UNPAID", paymentReviewPending: true }).label).toBe("Перевод на проверке");
    expect(orderPaymentPresentation({ status: "AWAITING_PAYMENT", paymentStatus: "UNPAID", partiallyPaid: true }).label).toBe("Частично оплачено");
  });
  it("preserves refund attention on delivered orders", () => {
    const result = orderOverview(data("DELIVERED", { paymentStatus: "PAID", returns: [{ status: "REFUND_SENT" }] }), true);
    expect(result.title).toBe("Заказ выполнен"); expect(result.openReturn).toBe(true); expect(result.payment.label).toBe("Возврат в процессе");
  });
  it("shows the pickup hold and keeps the payment confirmed during withdrawal", () => {
    const pending = data("READY_TO_SHIP", { paymentStatus: "PAID", returns: [{ status: "WITHDRAWAL_REQUESTED" }] });
    for (const supplier of [true, false]) expect(orderOverview(pending, supplier)).toMatchObject({
      title: "Выдача приостановлена", tab: "returns", openReturn: true, payment: { label: "Оплачено" },
    });
    const resumed = data("READY_TO_SHIP", { paymentStatus: "PAID", returns: [{ status: "WITHDRAWN" }] });
    expect(orderOverview(resumed, true)).toMatchObject({ tab: "shipments", openReturn: false, payment: { label: "Оплачено" } });
  });
  it.each(["REQUESTED", "DEFECT_PROPOSAL_DECLINED"])("shows the pickup hold over the shipment action for a defect at %s", status => {
    const order = data("READY_TO_SHIP", { paymentStatus: "PAID", returns: [{ kind: "PICKUP_DEFECT", status }] });
    for (const supplier of [true, false]) expect(orderOverview(order, supplier)).toMatchObject({
      title: "Выдача приостановлена", tab: "returns", handoffOnHold: true, payment: { label: "Оплачено" },
    });
  });
  it("keeps the previous pickup date until consent, and the hold until the stock is secured", () => {
    const originalReadyAt = "2026-12-12T06:00:00.000Z";
    const proposedReadyAt = "2026-12-13T06:00:00.000Z";
    const state = (status: string, acceptedAt: string | null) => data("READY_TO_SHIP", {
      paymentStatus: "PAID", pickupDefectWait: { status, acceptedAt, originalReadyAt, proposedReadyAt },
    });
    for (const status of ["PROPOSED", "DECLINED"]) expect(orderOverview(state(status, null), false)).toMatchObject({
      pickupReadyAt: originalReadyAt, handoffOnHold: true, tab: "returns",
    });
    expect(orderOverview(state("AWAITING_STOCK", originalReadyAt), true)).toMatchObject({ pickupReadyAt: proposedReadyAt, handoffOnHold: true });
    expect(orderOverview(state("STOCK_SECURED", originalReadyAt), true)).toMatchObject({ pickupReadyAt: proposedReadyAt, handoffOnHold: false });
  });
  it("partial delivery never completes the roadmap", () => {
    const result = orderOverview(data("PARTIALLY_FULFILLED", { paymentStatus: "PAID" }), false);
    expect(result.steps.at(-1)?.state).not.toBe("done"); expect(result.title).toBe("Заказ получен частично");
  });
  it("keeps paid pickup held after a replacement offer expires", () => {
    const readyAt = "2026-12-12T06:00:00.000Z";
    const expired = data("READY_TO_SHIP", { paymentStatus: "PAID", pickupDefectWait: {
      status: "EXPIRED", originalReadyAt: readyAt, proposedReadyAt: "2026-12-13T06:00:00.000Z", acceptedAt: null,
    } });
    for (const supplier of [true, false]) expect(orderOverview(expired, supplier)).toMatchObject({
      title: "Выдача приостановлена", tab: "returns", handoffOnHold: true, pickupReadyAt: readyAt, payment: { label: "Оплачено" },
    });
  });
  it("handles Russian item counts", () => {
    expect([1, 2, 11, 21, 112].map(orderItemCount)).toEqual(["1 позиция", "2 позиции", "11 позиций", "21 позиция", "112 позиций"]);
  });
});
