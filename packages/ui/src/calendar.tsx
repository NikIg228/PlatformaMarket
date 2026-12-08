"use client";
import { useEffect, useId, useRef, useState } from "react";
import { ChevronLeft24Regular } from "@fluentui/react-icons/svg/chevron-left";
import { ChevronRight24Regular } from "@fluentui/react-icons/svg/chevron-right";
import { DmButton } from "./actions";
import { calendarMonthDays, shiftCalendarDate, shiftCalendarMonth } from "./calendar-date";

/** A bounded single-date calendar with Monday-first weeks and keyboard navigation. */
export function DmCalendar({ value, onChange, min, max, locale = "ru", disabled = false }: {
  value: string; onChange: (value: string) => void; min: string; max: string; locale?: "ru" | "kk"; disabled?: boolean;
}) {
  const clamp = (date: string) => date < min ? min : date > max ? max : date;
  const [active, setActive] = useState(() => clamp(value || min));
  const month = active.slice(0, 7), dates = calendarMonthDays(month), id = useId();
  const buttons = useRef<Record<string, HTMLElement | null>>({}), focusPending = useRef(false);
  useEffect(() => { if (focusPending.current) { buttons.current[active]?.focus(); focusPending.current = false; } }, [active]);
  const move = (date: string, focus: boolean) => { focusPending.current = focus; setActive(clamp(date)); };
  const labels = locale === "kk" ? ["Дс", "Сс", "Ср", "Бс", "Жм", "Сб", "Жс"] : ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  const monthLabel = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T12:00:00Z`));
  return <div className="dm-calendar">
    <div className="dm-calendar-heading">
      <DmButton appearance="subtle" icon={<ChevronLeft24Regular />} disabled={disabled || month <= min.slice(0, 7)}
        aria-label={locale === "kk" ? "Алдыңғы ай" : "Предыдущий месяц"} onClick={() => move(shiftCalendarMonth(active, -1), false)} />
      <strong id={id} aria-live="polite">{monthLabel}</strong>
      <DmButton appearance="subtle" icon={<ChevronRight24Regular />} disabled={disabled || month >= max.slice(0, 7)}
        aria-label={locale === "kk" ? "Келесі ай" : "Следующий месяц"} onClick={() => move(shiftCalendarMonth(active, 1), false)} />
    </div>
    <div role="grid" aria-labelledby={id}>
      <div className="dm-calendar-week" role="row">{labels.map(label => <span role="columnheader" key={label}>{label}</span>)}</div>
      {Array.from({ length: dates.length / 7 }, (_, week) => <div className="dm-calendar-week" role="row" key={week}>
        {dates.slice(week * 7, week * 7 + 7).map((date, index) => <div role="gridcell" aria-selected={date ? date === value : undefined} key={date ?? index}>
          {date ? <DmButton layout="calendar" appearance={date === value ? "primary" : "subtle"} ref={button => { buttons.current[date] = button; }}
            disabled={disabled || date < min || date > max} tabIndex={date === active ? 0 : -1}
            aria-label={new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`))}
            onClick={() => { setActive(date); onChange(date); }} onKeyDown={event => {
              let next: string | undefined;
              const weekday = (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
              if (event.key === "ArrowLeft") next = shiftCalendarDate(date, -1);
              if (event.key === "ArrowRight") next = shiftCalendarDate(date, 1);
              if (event.key === "ArrowUp") next = shiftCalendarDate(date, -7);
              if (event.key === "ArrowDown") next = shiftCalendarDate(date, 7);
              if (event.key === "Home") next = shiftCalendarDate(date, -weekday);
              if (event.key === "End") next = shiftCalendarDate(date, 6 - weekday);
              if (event.key === "PageUp") next = shiftCalendarMonth(date, -1);
              if (event.key === "PageDown") next = shiftCalendarMonth(date, 1);
              if (next) { event.preventDefault(); move(next, true); }
            }}>{Number(date.slice(-2))}</DmButton> : null}
        </div>)}
      </div>)}
    </div>
  </div>;
}
