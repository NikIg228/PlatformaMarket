import { describe, expect, it } from "vitest";
import { orderCardPaymentSchema } from "./order-payment.js";
describe("clinic card payment request", () => {
  const input = { method: "CORPORATE_CARD", expectedVersion: 4, idempotencyKey: "payment-123" };
  it.each(["CORPORATE_CARD", "PERSONAL_CARD"])("accepts %s without changing buyer", method => {
    expect(orderCardPaymentSchema.parse({ ...input, method })).toEqual({ ...input, method });
  });
  it.each([{ buyerOrganizationId: "other" }, { payerUserId: "other" }, { method: "BANK_TRANSFER" }, { expectedVersion: 0 }])("rejects invalid or caller-selected ownership %j", change => {
    expect(orderCardPaymentSchema.safeParse({ ...input, ...change }).success).toBe(false);
  });
});
