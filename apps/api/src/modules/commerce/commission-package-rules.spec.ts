import { describe, expect, it } from "vitest";
import { commissionInvoiceBalance, commissionPackageDeadline, commissionTestCalendar, commissionTestMonthBounds } from "./commission-package-rules";

describe("commission package rules", () => {
  const available = new Date("2026-12-03T05:00:00Z");
  const sent = new Date("2026-12-04T05:00:00Z");
  const calendar = { ...commissionTestCalendar, exceptions: [{ date: "2026-12-08", intervals: [] }] };

  it("waits for both events, then skips non-working days from the later one", () => {
    expect(commissionPackageDeadline(available, null, calendar)).toBeNull();
    expect(commissionPackageDeadline(null, sent, calendar)).toBeNull();
    expect(commissionPackageDeadline(available, sent, calendar)?.toISOString()).toBe("2026-12-14T13:00:00.000Z");
    expect(commissionPackageDeadline(new Date("2026-12-07T05:00:00Z"), sent, calendar)?.toISOString()).toBe("2026-12-15T13:00:00.000Z");
  });

  it("keeps proof and actual receipts distinct and preserves a signed adjustment", () => {
    expect(commissionInvoiceBalance(1_000_000n, 0n, true, 1)).toMatchObject({ status: "UNDER_REVIEW", outstandingMinor: "1000000" });
    expect(commissionInvoiceBalance(1_000_000n, 600_000n, true, 1)).toMatchObject({ status: "PARTIALLY_PAID", outstandingMinor: "400000" });
    expect(commissionInvoiceBalance(1_000_000n, 1_000_000n, true, 1)).toMatchObject({ status: "PAID", outstandingMinor: "0" });
    expect(commissionInvoiceBalance(-200_000n, 0n, true, 0)).toMatchObject({ status: "NO_PAYMENT_DUE", invoiceMinor: "0" });
    expect(commissionInvoiceBalance(1_000_000n, 600_000n, false, 1)).toMatchObject({ status: "SUPERSEDED" });
  });

  it("closes a month at local midnight including the December boundary", () => {
    expect(commissionTestMonthBounds("2026-12")).toEqual({ from: new Date("2026-11-30T19:00:00Z"), to: new Date("2026-12-31T19:00:00Z") });
  });

  it("distinguishes credit settlement from bank payment", () => {
    expect(commissionInvoiceBalance(1_200_000n, 0n, true, 0, 1_000_000n))
      .toMatchObject({ status: "PARTIALLY_SETTLED", outstandingMinor: "200000", confirmedMinor: "0" });
    expect(commissionInvoiceBalance(1_200_000n, 200_000n, true, 0, 1_000_000n))
      .toMatchObject({ status: "SETTLED", outstandingMinor: "0", confirmedMinor: "200000" });
  });
});
