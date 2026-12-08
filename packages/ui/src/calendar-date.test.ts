import { describe, expect, it } from "vitest";
import { calendarMonthDays, shiftCalendarDate, shiftCalendarMonth } from "./calendar-date";
describe("calendar navigation", () => {
  it("aligns Monday-first grids and leap days", () => {
    expect(calendarMonthDays("2026-12").slice(0, 3)).toEqual([null, "2026-12-01", "2026-12-02"]);
    expect(calendarMonthDays("2028-02")).toContain("2028-02-29");
    expect(calendarMonthDays("2027-02")).not.toContain("2027-02-29");
  });
  it("moves across months and years without losing the end-of-month date", () => {
    expect(shiftCalendarMonth("2028-01-31", 1)).toBe("2028-02-29");
    expect(shiftCalendarMonth("2026-12-31", 1)).toBe("2027-01-31");
    expect(shiftCalendarDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftCalendarDate("2028-03-01", -1)).toBe("2028-02-29");
  });
});
