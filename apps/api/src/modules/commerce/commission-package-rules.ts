import type { CommissionPackageView, SupplierCalendarFields } from "@marketplace/schemas";
import { supplierReviewDeadline } from "./supplier-calendar-rules";

export const commissionTestCalendar: SupplierCalendarFields = {
  timezone: "Asia/Qyzylorda",
  week: Array.from({ length: 7 }, (_, index) => ({
    day: index + 1,
    intervals: index < 5 ? [{ fromMinute: 540, toMinute: 1080 }] : [],
  })),
  exceptions: [],
};

export function commissionPackageDeadline(availableAt: Date | null, sentAt: Date | null, calendar: SupplierCalendarFields) {
  if (!availableAt || !sentAt) return null;
  let due = new Date(Math.max(+availableAt, +sentAt));
  for (let day = 0; day < 5; day++) due = supplierReviewDeadline(due, calendar);
  return due;
}

export function commissionInvoiceBalance(accrued: bigint, confirmed: bigint, isCurrent: boolean, proofCount: number, appliedCredit = 0n) {
  const invoice = accrued > 0n ? accrued : 0n;
  const coverage = confirmed + appliedCredit;
  const outstanding = invoice > coverage ? invoice - coverage : 0n;
  let status: CommissionPackageView["status"];
  if (!isCurrent) status = "SUPERSEDED";
  else if (invoice === 0n) status = "NO_PAYMENT_DUE";
  else if (appliedCredit > 0n) status = outstanding === 0n ? "SETTLED" : "PARTIALLY_SETTLED";
  else if (outstanding === 0n) status = "PAID";
  else if (confirmed > 0n) status = "PARTIALLY_PAID";
  else status = proofCount > 0 ? "UNDER_REVIEW" : "AWAITING_PAYMENT";
  return { invoiceMinor: invoice.toString(), outstandingMinor: outstanding.toString(), confirmedMinor: confirmed.toString(), status };
}

export function commissionTestMonthBounds(month: string) {
  // The test policy uses Kazakhstan's fixed UTC+5 offset from 2026 onward.
  const [year, monthNumber] = month.split("-").map(Number) as [number, number];
  const start = (index: number) => new Date(Date.UTC(year, index, 1, -5));
  return { from: start(monthNumber - 1), to: start(monthNumber) };
}
