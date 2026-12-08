import type { SupplierCalendarFields } from "@marketplace/schemas";

type WorkingDates = Pick<SupplierCalendarFields, "week" | "exceptions">;

const testCalendar: WorkingDates = {
  week: Array.from({ length: 7 }, (_, index) => ({
    day: index + 1, intervals: index < 5 ? [{ fromMinute: 540, toMinute: 1080 }] : [],
  })),
  exceptions: [],
};

export function agentReconciliationDeadline(month: string, calendar: WorkingDates) {
  const [year, monthNumber] = month.split("-").map(Number) as [number, number];
  // Work with calendar dates. No end-of-day time has been selected for payouts.
  const day = new Date(Date.UTC(year, monthNumber, 15));
  const nominalDate = day.toISOString().slice(0, 10);
  const week = new Map(calendar.week.map(entry => [entry.day, entry.intervals]));
  const exceptions = new Map(calendar.exceptions.map(entry => [entry.date, entry.intervals]));
  for (let offset = 0; offset < (exceptions.size + 1) * 7; offset++) {
    const date = day.toISOString().slice(0, 10);
    const weekday = day.getUTCDay() || 7;
    if ((exceptions.get(date) ?? week.get(weekday))?.length) return { nominalDate, dueDate: date };
    day.setUTCDate(day.getUTCDate() - 1);
  }
  return null;
}

export function agentReconciliationTestEnabled() {
  const database = process.env.DATABASE_URL;
  if (process.env.NODE_ENV !== "test" || process.env.AGENT_RECONCILIATION_TEST_MODE !== "true" ||
      !database || process.env.POSTGRES_TEST_DATABASE_URL !== database) return false;
  try {
    const url = new URL(database);
    const hosted = process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted";
    return ["postgres:", "postgresql:"].includes(url.protocol) && ["localhost", "127.0.0.1"].includes(url.hostname) &&
        url.port === "5432" && url.search === "?schema=public" &&
        url.pathname === (hosted ? "/marketplace" : "/dentmarket_audit_20260914");
  } catch {
    return false;
  }
}

export function agentReconciliationTestDeadline(month: string) {
  return agentReconciliationTestEnabled() ? agentReconciliationDeadline(month, testCalendar) : null;
}
