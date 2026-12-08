import { describe, expect, it } from "vitest";
import { defaultSupplierCalendar } from "@marketplace/schemas";
import { calendarDraft, formatTimeInput, parseCalendarDraft, validExceptionDraft } from "./calendar-draft";

describe("calendar editor payload", () => {
  it("formats four digits without changing partial input or hiding invalid time", () => {
    expect(["1", "12", "120", "1200"].map(formatTimeInput)).toEqual(["1", "12", "120", "12:00"]);
    expect(formatTimeInput("0000")).toBe("00:00");
    expect(formatTimeInput("2400")).toBe("24:00");
    expect(formatTimeInput("12:00")).toBe("12:00");
    expect(formatTimeInput("")).toBe("");
    expect(formatTimeInput("2561")).toBe("25:61");
    expect(validExceptionDraft({ date: "2026-12-16", intervals: [{ from: formatTimeInput("2561"), to: "18:00" }] })).toBe(false);
  });
  it("validates manual dates and working hours, including end of day", () => {
    expect(validExceptionDraft({ date: "2027-01-01", intervals: [] })).toBe(true);
    expect(validExceptionDraft({ date: "2027-02-29", intervals: [] })).toBe(false);
    expect(validExceptionDraft({ date: "", intervals: [] })).toBe(false);
    expect(validExceptionDraft({ date: "2028-02-29", intervals: [{ from: "12:00", to: "24:00" }] })).toBe(true);
    expect(validExceptionDraft({ date: "2028-02-29", intervals: [{ from: "18:00", to: "12:00" }] })).toBe(false);
  });
  it("round trips the default, a break, midnight and a closed exception", () => {
    const value = defaultSupplierCalendar();
    value.week[0]!.intervals = [{ fromMinute: 0, toMinute: 720 }, { fromMinute: 780, toMinute: 1440 }];
    value.exceptions = [{ date: "2026-12-16", intervals: [] }];
    expect(parseCalendarDraft(calendarDraft(value))).toEqual({ success: true, data: value });
  });
  it.each(["", "9:00", "24:01", "10:60", "ab:cd"])("preserves invalid draft %s instead of silently coercing it", time => {
    const draft = calendarDraft(defaultSupplierCalendar());
    draft.week[0]!.intervals[0]!.from = time;
    expect(parseCalendarDraft(draft).success).toBe(false);
    expect(draft.week[0]!.intervals[0]!.from).toBe(time);
  });
  it("rejects overlapping intervals and duplicate dates", () => {
    const draft = calendarDraft(defaultSupplierCalendar());
    draft.week[0]!.intervals.push({ from: "17:00", to: "19:00" });
    expect(parseCalendarDraft(draft).success).toBe(false);
    draft.week[0]!.intervals.pop();
    draft.exceptions = [{ date: "2026-12-16", intervals: [] }, { date: "2026-12-16", intervals: [] }];
    expect(parseCalendarDraft(draft).success).toBe(false);
  });
  it("does not turn holidays into automatic days off", () => {
    expect(parseCalendarDraft(calendarDraft(defaultSupplierCalendar())).data?.exceptions).toEqual([]);
  });
});
