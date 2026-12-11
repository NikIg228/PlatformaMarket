import { describe, expect, it } from "vitest";
import { commissionSettlementMonth, projectCommissionSettlement, type CommissionSettlementEvent } from "./commission-settlement";

const original = { orderNumber: "P35-ORDER", commissionMinor: "1000000" };
const payment = (id: string, amountMinor: string) => ({ id, amountMinor, receivedAt: "2026-11-01T05:00:00.000Z" });
const received: CommissionSettlementEvent = {
  id: "receive", orderNumber: original.orderNumber, kind: "RECEIVED", occurredAt: new Date("2026-10-31T18:59:59Z"), amountMinor: 1000000n,
};
const returned: CommissionSettlementEvent = {
  ...received, id: "return", kind: "RETURNED", occurredAt: new Date("2026-11-08T05:00:00Z"), amountMinor: -1000000n,
};
const base = { packageId: "source", month: "2026-10", accruedMinor: 1000000n, snapshot: [original],
  confirmedPayments: [payment("one", "600000")], orderHistory: new Map([[original.orderNumber, [received]]]),
  monthsWithPositiveReceipts: new Set<string>(),
};

describe("commission settlement", () => {
  it("represents the partial 6000 payment and its 4000 debt before a return", () => {
    expect(projectCommissionSettlement(base)).toMatchObject({
      confirmedPayments: base.confirmedPayments, accruedAfterReturnsMinor: "1000000", debtMinor: "400000", returnCreditMinor: "0",
    });
  });

  it("retains both payments, with zero accrued and 10000 return credit after a full late return", () => {
    const confirmedPayments = [...base.confirmedPayments, payment("two", "400000")];
    const input = { ...base, confirmedPayments, orderHistory: new Map([[original.orderNumber, [received, returned]]]) };
    const result = projectCommissionSettlement(input);
    expect(result).toMatchObject({ confirmedPayments, accruedAfterReturnsMinor: "0", debtMinor: "0", returnCreditMinor: "1000000",
      lateReturns: [{ id: "return", orderNumber: original.orderNumber, amountMinor: "1000000" }],
    });
    expect(projectCommissionSettlement(input)).toEqual(result);
  });

  it("separates extra bank money from credit and limits credit to the paid amount", () => {
    const input = { ...base, orderHistory: new Map([[original.orderNumber, [received, returned]]]) };
    expect(projectCommissionSettlement(input)).toMatchObject({ debtMinor: "0", returnCreditMinor: "600000", unallocatedPaymentMinor: "0" });
    expect(projectCommissionSettlement({ ...input, confirmedPayments: [payment("one", "1100000")] }))
      .toMatchObject({ debtMinor: "0", returnCreditMinor: "1000000", unallocatedPaymentMinor: "100000" });
  });

  it("subtracts spent credit from the source while retaining both bank receipts", () => {
    const confirmedPayments = [...base.confirmedPayments, payment("two", "400000")];
    const input = { ...base, confirmedPayments, orderHistory: new Map([[original.orderNumber, [received, returned]]]) };
    expect(projectCommissionSettlement({ ...input, usedReturnCredit: 1000000n })).toMatchObject({
      confirmedPayments, debtMinor: "0", returnCreditMinor: "0", usedReturnCreditMinor: "1000000",
    });
    expect(projectCommissionSettlement({ ...input, usedReturnCredit: 1000001n }))
      .toMatchObject({ debtMinor: null, returnCreditMinor: null, usedReturnCreditMinor: "1000001" });
  });

  it("treats credit separately from cash on the target and identifies an excess bank receipt", () => {
    const input = { ...base, accruedMinor: 1200000n, snapshot: [{ ...original, commissionMinor: "1200000" }],
      confirmedPayments: [], appliedCredit: 1000000n,
    };
    expect(projectCommissionSettlement(input)).toMatchObject({
      confirmedPayments: [], debtMinor: "200000", appliedCreditMinor: "1000000", returnCreditMinor: "0",
    });
    expect(projectCommissionSettlement({ ...input, confirmedPayments: [payment("three", "210000")] })).toMatchObject({
      debtMinor: "0", unallocatedPaymentMinor: "10000", returnCreditMinor: "0",
    });
  });

  it("does not allocate across ambiguous source months, mixed return periods, or missing snapshots", () => {
    const laterReceipt = { ...received, id: "later-receipt", occurredAt: new Date("2026-11-03T05:00:00Z") };
    const lateHistory = new Map([[original.orderNumber, [received, returned]]]);
    for (const input of [
      { ...base, snapshot: null },
      { ...base, orderHistory: new Map([[original.orderNumber, [received, laterReceipt, returned]]]) },
      { ...base, orderHistory: lateHistory, monthsWithPositiveReceipts: new Set(["2026-11"]) },
    ]) expect(projectCommissionSettlement(input)).toMatchObject({ debtMinor: null, returnCreditMinor: null, lateReturns: [] });
  });

  it("uses the accounting timezone boundary and leaves same-month reversals inside the source invoice", () => {
    expect(commissionSettlementMonth(received.occurredAt)).toBe("2026-10");
    expect(commissionSettlementMonth(new Date("2026-10-31T19:00:00Z"))).toBe("2026-11");
    const sameMonth = { ...returned, occurredAt: received.occurredAt };
    expect(projectCommissionSettlement({ ...base, orderHistory: new Map([[original.orderNumber, [received, sameMonth]]]) }))
      .toMatchObject({ debtMinor: "400000", returnCreditMinor: "0", lateReturns: [] });
  });
});
