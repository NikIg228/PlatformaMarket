// Five-day calendar, including the January 3 ↔ January 5 transfer.
// https://www.gov.kz/org/enbek/documents/details/1034069?lang=ru
// https://www.gov.kz/org/zhambyl-taraz/press/news/details/1128096?lang=ru
const calendar = new Map([
  [2026, {
    daysOff: new Set(["01-01", "01-02", "01-05", "01-07", "03-09", "03-23", "03-24", "03-25",
      "05-01", "05-07", "05-11", "05-27", "07-06", "10-26", "12-16"]),
    workingWeekends: new Set(["01-03"]),
  }],
]);
const utcOffsetHours = 5;
const deadlineHour = 18;

export function manualRefundDeadline(agreedAt: Date): Date | null {
  const localDay = new Date(agreedAt.getTime() + utcOffsetHours * 3_600_000);
  localDay.setUTCHours(0, 0, 0, 0);
  for (;;) {
    localDay.setUTCDate(localDay.getUTCDate() + 1);
    const year = calendar.get(localDay.getUTCFullYear());
    if (!year) return null;
    const date = localDay.toISOString().slice(5, 10);
    const weekday = localDay.getUTCDay();
    if (year.workingWeekends.has(date) || (weekday > 0 && weekday < 6 && !year.daysOff.has(date))) {
      localDay.setUTCHours(deadlineHour - utcOffsetHours);
      return localDay;
    }
  }
}
