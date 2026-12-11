import { describe, expect, it } from "vitest";
import { manualRefundDeadline } from "./manual-refund-calendar";

describe("Kazakhstan manual refund calendar", () => {
  it.each([
    ["2026-10-23T08:00:00Z", "2026-10-27T13:00:00.000Z"],
    ["2026-12-11T17:59:59Z", "2026-12-14T13:00:00.000Z"],
    ["2026-12-14T19:00:00Z", "2026-12-17T13:00:00.000Z"],
    ["2026-01-02T12:00:00Z", "2026-01-03T13:00:00.000Z"],
    ["2026-01-03T12:00:00Z", "2026-01-06T13:00:00.000Z"],
  ])("calculates the next working date in UTC+5 from %s", (start, due) => {
    expect(manualRefundDeadline(new Date(start))?.toISOString()).toBe(due);
  });
  it("does not guess an unpublished year's working dates", () => {
    expect(manualRefundDeadline(new Date("2026-12-31T12:00:00Z"))).toBeNull();
  });
});
