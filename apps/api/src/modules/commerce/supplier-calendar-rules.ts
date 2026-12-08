import type { SupplierCalendarFields } from "@marketplace/schemas";

const weekdays: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** Calendar exceptions replace weekly hours. End means the end of the last interval. */
export function supplierInvoiceDeadline(issuedAt: Date, calendar: SupplierCalendarFields) {
  return workingDateDeadline(new Date(+issuedAt + 48 * 3600_000), calendar, false);
}

export function supplierReviewDeadline(reportedAt: Date, calendar: SupplierCalendarFields) {
  return workingDateDeadline(reportedAt, calendar, true);
}

function workingDateDeadline(start: Date, calendar: SupplierCalendarFields, nextDay: boolean) {
  const local = calendarLocalTime(calendar.timezone);
  const week = new Map(calendar.week.map(day => [day.day, day.intervals]));
  const exceptions = new Map(calendar.exceptions.map(day => [day.date, day.intervals]));
  let cursor = +start;
  for (let days = 0; days <= (calendar.exceptions.length + 2) * 7; days++) {
    const current = local(cursor);
    const intervals = exceptions.get(current.date) ?? week.get(current.day) ?? [];
    if (intervals.length && !nextDay && !days) return start;
    const end = nextLocalDate(cursor, current.date, local);
    if (intervals.length && days) {
      const minute = Math.max(...intervals.map(interval => interval.toMinute));
      if (minute === 1440) return new Date(end);
      // Walk backwards in real time to handle a repeated or skipped local hour.
      for (let instant = end - 60_000; instant >= cursor; instant -= 60_000)
        if (local(instant).minute < minute) return new Date(instant + 60_000);
    }
    cursor = end;
  }
  throw new RangeError("Calendar has no reachable working date");
}

/** Count elapsed time inside local working intervals, including repeated DST minutes.
 * Date exceptions replace the weekly intervals; holiday labels never enter this calculation. */
export function supplierResponseDeadline(start: Date, calendar: SupplierCalendarFields, workingMinutes = 60): Date {
  if (!Number.isFinite(start.getTime()) || !Number.isInteger(workingMinutes) || workingMinutes < 1 || workingMinutes > 120)
    throw new RangeError("Expected a valid start and 1–120 working minutes");
  return walkCalendar(start, calendar, workingMinutes);
}

export function supplierProcessingStart(start: Date, calendar: SupplierCalendarFields): Date {
  if (!Number.isFinite(start.getTime())) throw new RangeError("Expected a valid start");
  return walkCalendar(start, calendar, 0);
}

function calendarLocalTime(timeZone: string) {
  const format = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return (timestamp: number) => {
    const parts = Object.fromEntries(format.formatToParts(timestamp).map(part => [part.type, part.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, day: weekdays[parts.weekday!]!, minute: Number(parts.hour) * 60 + Number(parts.minute) };
  };
}

function nextLocalDate(cursor: number, date: string, local: ReturnType<typeof calendarLocalTime>) {
  let low = cursor, high = cursor + 26 * 3600_000;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (local(middle).date === date) low = middle; else high = middle;
  }
  return high;
}

function walkCalendar(start: Date, calendar: SupplierCalendarFields, workingMinutes: number): Date {
  const local = calendarLocalTime(calendar.timezone);
  const week = new Map(calendar.week.map(day => [day.day, day.intervals]));
  const exceptions = new Map(calendar.exceptions.map(day => [day.date, day.intervals]));
  let cursor = start.getTime(), remaining = workingMinutes * 60_000;
  // At least one weekly minute is required by the schema. Each exception can
  // remove at most one working date; include a day for a timezone transition.
  const limit = cursor + (calendar.exceptions.length + Math.max(1, workingMinutes) * 7 + 2) * 26 * 3600_000;
  while (cursor < limit) {
    const current = local(cursor);
    const intervals = exceptions.get(current.date) ?? week.get(current.day) ?? [];
    if (!intervals.length) {
      // Skip a closed local date without assuming every day is 24 hours long.
      cursor = nextLocalDate(cursor, current.date, local);
      continue;
    }
    const next = Math.floor(cursor / 60_000) * 60_000 + 60_000;
    if (intervals.some(interval => current.minute >= interval.fromMinute && current.minute < interval.toMinute)) {
      const elapsed = next - cursor;
      if (remaining <= elapsed) return new Date(cursor + remaining);
      remaining -= elapsed;
    }
    cursor = next;
  }
  throw new RangeError("Calendar has no reachable response deadline");
}
