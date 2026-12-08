import { expect, it } from "vitest";
import { assertProposalPaymentAllowed, supplierOrderPayableMinor } from "./order-proposal-payment";

it("includes supplier delivery exactly once and keeps Platforma delivery separate", () => {
  const order = { subtotalAmountMinor: "9007199254740993", deliveryAmountMinor: "7", deliveryRecipient: "SUPPLIER" };
  expect(supplierOrderPayableMinor(order)).toBe("9007199254741000");
  expect(supplierOrderPayableMinor({ ...order, deliveryRecipient: "PLATFORMA" })).toBe("9007199254740993");
});
it("blocks new payment during negotiation and at delivery expiry without changing paid money", () => {
  const now = new Date("2026-11-17T04:00:00Z"), order = { subtotalAmountMinor: "100", proposalState: "AGREED", paymentStatus: "UNPAID", deliveryValidUntil: now };
  for (const proposalState of ["PENDING", "REVIEW_REQUIRED"]) expect(() => assertProposalPaymentAllowed({ ...order, proposalState }, now)).toThrow("согласуйте");
  expect(() => assertProposalPaymentAllowed(order, now)).toThrow("истёк");
  expect(() => assertProposalPaymentAllowed({ ...order, paymentStatus: "PAID" }, now)).not.toThrow();
  expect(() => assertProposalPaymentAllowed({ subtotalAmountMinor: "100" }, now)).not.toThrow();
  expect(() => assertProposalPaymentAllowed({ subtotalAmountMinor: "100", proposalState: "NONE", paymentStatus: "UNPAID" }, now)).toThrow("доставки");
});
