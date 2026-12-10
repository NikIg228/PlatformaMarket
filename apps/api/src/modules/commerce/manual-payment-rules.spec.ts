import { describe, expect, it } from "vitest";
import { manualPaymentSummary, partialCancellationRefundMinor, workingMinutesElapsed } from "./manual-payment-rules";
import type { SupplierPaymentPolicyFields } from "@marketplace/schemas";

describe("manual payment ledger", () => {
  it("counts only received amounts and keeps exact remaining and excess values", () => {
    const total = "9007199254740995";
    const claims = [{ status: "PENDING", amountMinor: total }, { status: "CONFIRMED", amountMinor: total, receivedAmountMinor: "9007199254740993" }];
    expect(manualPaymentSummary(total, claims)).toEqual({ confirmedAmountMinor: "9007199254740993", remainingAmountMinor: "2", overpaidAmountMinor: "0", status: "PARTIALLY_RECEIVED" });
    claims.push({ status: "CONFIRMED", amountMinor: "12", receivedAmountMinor: "12" });
    expect(manualPaymentSummary(total, claims)).toEqual({ confirmedAmountMinor: "9007199254741005", remainingAmountMinor: "0", overpaidAmountMinor: "10", status: "OVERPAID" });
  });
  it("preserves legacy confirmed values without turning a reported receipt into money", () => {
    expect(manualPaymentSummary("100", [{ status: "CONFIRMED", amountMinor: "100" }]).status).toBe("PAID");
    expect(manualPaymentSummary("100", [{ status: "NOT_RECEIVED", amountMinor: "100" }]).confirmedAmountMinor).toBe("0");
    expect(manualPaymentSummary("100", [{ status: "DISPUTED", amountMinor: "100" }]).status).toBe("DISPUTED");
  });
  it.each(["AGREED", "REFUND_SENT", "REFUND_RECEIVED"])("keeps partial cancellation in its own refund at %s", status => {
    const refunds = partialCancellationRefundMinor([
      { kind: "PARTIAL_CANCELLATION", status, amountMinor: "150000" },
      { kind: "PARTIAL_CANCELLATION", status: "REJECTED", amountMinor: "50000" },
      { kind: "PARTIAL_CANCELLATION", status: "REQUESTED", amountMinor: "20000" },
    ]);
    const summary = manualPaymentSummary("300000", [{ status: "CONFIRMED", amountMinor: "450000" }], refunds);
    expect(summary).toEqual({ confirmedAmountMinor: "450000", remainingAmountMinor: "0", overpaidAmountMinor: "0", status: "PAID" });
    const overpaid = manualPaymentSummary("300000", [{ status: "CONFIRMED", amountMinor: "460000" }], refunds);
    expect(overpaid.overpaidAmountMinor).toBe("10000");
  });
  it("counts only approved defect reductions against confirmed money", () => {
    const refunds = partialCancellationRefundMinor([
      { kind: "PICKUP_DEFECT", status: "AGREED", amountMinor: "150000" },
      { kind: "PICKUP_DEFECT", status: "REQUESTED", amountMinor: "20000" },
      { kind: "PICKUP_DEFECT", status: "DEFECT_PROPOSAL_DECLINED", amountMinor: "50000" },
    ]);
    expect(manualPaymentSummary("300000", [{ status: "CONFIRMED", amountMinor: "450000" }], refunds)).toMatchObject({
      confirmedAmountMinor: "450000", overpaidAmountMinor: "0", remainingAmountMinor: "0",
    });
  });
});

describe("payment reaction working minutes", () => {
  const policy: SupplierPaymentPolicyFields = { primaryUserId: "primary", backupUserId: "backup", timezone: "Asia/Almaty",
    workingWindows: [1, 2, 3, 4, 5].map(day => ({ day, fromMinute: 9 * 60, toMinute: 18 * 60 })) };
  it("pauses outside hours/weekends and counts exact threshold boundaries", () => {
    const friday = new Date("2026-10-02T12:50:00Z"); // Friday 17:50, UTC+5.
    expect(workingMinutesElapsed(friday, new Date("2026-10-05T04:04:59Z"), policy)).toBeLessThan(15);
    expect(workingMinutesElapsed(friday, new Date("2026-10-05T04:05:00Z"), policy)).toBe(15);
    expect(workingMinutesElapsed(friday, new Date("2026-10-05T04:20:00Z"), policy)).toBe(30);
    expect(workingMinutesElapsed(friday, new Date("2026-10-05T04:50:00Z"), policy)).toBe(60);
  });
  it("does not count an elapsed hour skipped by a daylight-saving transition", () => {
    const dst = { ...policy, timezone: "Europe/Berlin", workingWindows: [{ day: 7, fromMinute: 120, toMinute: 240 }] };
    expect(workingMinutesElapsed(new Date("2026-03-29T00:30:00Z"), new Date("2026-03-29T01:30:00Z"), dst)).toBe(30);
  });
  it("does not lose a threshold to fractional-minute accumulation", () => {
    const allDay = { ...policy, workingWindows: [1, 2, 3, 4, 5, 6, 7].map(day => ({ day, fromMinute: 0, toMinute: 1440 })) };
    for (const milliseconds of [1, 7, 123, 999, 45231, 59999]) for (const minutes of [15, 30, 60]) {
      const start = new Date(Date.UTC(2026, 9, 1, 11, 0, 0, milliseconds));
      expect(workingMinutesElapsed(start, new Date(+start + minutes * 60_000), allDay)).toBe(minutes);
      expect(workingMinutesElapsed(start, new Date(+start + minutes * 60_000 - 1), allDay)).toBeLessThan(minutes);
    }
  });
});
