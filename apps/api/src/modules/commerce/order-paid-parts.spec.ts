import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { orderWorkflowCommandSchema } from "@marketplace/schemas";
import { allocatePaidPart } from "./order-paid-parts";
import { unpaidOrderStock } from "./manual-order-stock";
import { returnedLineAmount } from "./order-manual-return";

describe("paid-part allocation", () => {
  it("allocates exact minor units across receipts and cannot reuse a consumed receipt", () => {
    const receipts = [{ claimId: "a", amountMinor: "9007199254740993" }, { claimId: "b", amountMinor: "5" }];
    const used = allocatePaidPart(9007199254740995n, receipts, []);
    expect(used).toEqual([receipts[0], { claimId: "b", amountMinor: "2" }]);
    expect(() => allocatePaidPart(4n, receipts, used)).toThrow("нераспределённой суммы");
    expect(allocatePaidPart(3n, receipts, used)).toEqual([{ claimId: "b", amountMinor: "3" }]);
  });

  it("rounds against the cumulative line total and leaves only unconsumed stock for top-up", () => {
    const decimal = (value: string) => new Prisma.Decimal(value);
    const line = ["0", "0.333333", "0.666666"].map((previous, index) => returnedLineAmount(decimal("2"), decimal("1"), decimal(previous), decimal(index === 2 ? "0.333334" : "0.333333")).toString());
    expect(line).toEqual(["1", "0", "1"]);
    expect(unpaidOrderStock({ supplierOrganizationId: "supplier", items: [{ acceptedQuantity: decimal("0.3"), paidPartQuantity: decimal("0.2") }] }).items[0].acceptedQuantity.toString()).toBe("0.1");
  });

  it.each(["0", "0.000000", "-1", "0.0000001"])("rejects invalid contract quantity %s", quantity => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(orderWorkflowCommandSchema.safeParse({ action: "PROPOSE_PAID_PART", expectedVersion: 1, idempotencyKey: id, items: [{ itemId: id, quantity }] }).success).toBe(false);
  });
});
