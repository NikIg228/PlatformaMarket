"use client";
import { useRef, useState } from "react";
import { DmAction, DmButton, DmCalendar, DmDialog, DmField, DmHeading, DmTable } from "@marketplace/ui";
import { supplierCalendarDateBounds } from "@marketplace/schemas";
import { Dismiss24Regular } from "@fluentui/react-icons/svg/dismiss";
import { Calendar24Regular } from "@fluentui/react-icons/svg/calendar";
import { CalendarIntervals } from "./calendar-intervals";
import { calendarCopy, type CalendarLocale } from "./calendar-copy";
import { validExceptionDraft, type CalendarDraft, type IntervalDraft } from "./calendar-draft";
import styles from "./calendar.module.css";

type Exception = CalendarDraft["exceptions"][number];
export function CalendarExceptions({ value, onChange, issues, disabled, locale, timezone }: {
  value: Exception[]; onChange: (value: Exception[]) => void; issues: string[];
  disabled: boolean; locale: CalendarLocale; timezone: string;
}) {
  const t = calendarCopy[locale], bounds = supplierCalendarDateBounds(timezone);
  const [dialogOpen, setDialogOpen] = useState(false), [editIndex, setEditIndex] = useState<number | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const [date, setDate] = useState("");
  const [working, setWorking] = useState(false);
  const [hours, setHours] = useState<IntervalDraft[]>([{ from: "09:00", to: "18:00" }]);
  const [attempted, setAttempted] = useState(false);
  const candidate = { date, intervals: working ? hours : [] };
  const duplicate = value.some((row, index) => row.date === date && index !== editIndex);
  const validDate = validExceptionDraft({ date, intervals: [] }) && date >= bounds.min && date <= bounds.max;
  const validHours = !working || (hours.length > 0 && validExceptionDraft({ ...candidate, date: "2000-01-01" }));
  const formatDate = (day: string) => validExceptionDraft({ date: day, intervals: [] })
    ? new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`)) : t.date;
  const open = (button: HTMLElement, index: number | null = null) => {
    trigger.current = button; setEditIndex(index);
    const row = index === null ? undefined : value[index];
    setDate(row && row.date >= bounds.min && row.date <= bounds.max ? row.date : "");
    setWorking(!!row?.intervals.length); setHours(row?.intervals.length ? row.intervals.map(interval => ({ ...interval })) : [{ from: "09:00", to: "18:00" }]);
    setAttempted(false); setDialogOpen(true);
  };
  const apply = () => {
    setAttempted(true);
    if (disabled || (editIndex === null && value.length >= 366) || duplicate || !validDate || !validHours) return;
    onChange(editIndex === null ? [...value, candidate] : value.map((row, index) => index === editIndex ? candidate : row));
    setDialogOpen(false);
  };
  const update = (index: number, patch: Partial<Exception>) => onChange(value.map((row, at) => at === index ? { ...row, ...patch } : row));
  return <section className={styles.section} aria-label={t.exceptions}>
    <DmHeading level={3} title={t.exceptions} description={t.exceptionHelp} />
    {value.length > 0 ? <DmTable className={`${styles.weekTable} ${styles.exceptionTable}`} caption={t.exceptions} columns={[
      { key: "date", label: t.date }, { key: "periods", label: t.periods }, { key: "actions", label: t.actions },
    ]}>
      {value.map((row, index) => {
        const rangeError = issues.includes(`exceptions.${index}.dateRange`);
        const dateError = rangeError || issues.includes("exceptions") || issues.some(issue => issue.startsWith(`exceptions.${index}.date`));
        const timeError = issues.some(issue => issue.startsWith(`exceptions.${index}.intervals`));
        return <tr key={index}>
          <td><DmField validationState={dateError ? "error" : "none"} validationMessage={dateError ? rangeError ? t.dateRange : t.dateError : undefined}>
            <DmButton appearance="subtle" layout="inline" icon={<Calendar24Regular />} aria-label={`${t.date} · ${index + 1}: ${formatDate(row.date)}`} aria-invalid={dateError}
              disabled={disabled} onClick={event => open(event.currentTarget, index)}>{formatDate(row.date)}</DmButton>
          </DmField></td>
          <td><CalendarIntervals compact value={row.intervals} locale={locale} label={`${t.date} ${index + 1}`} disabled={disabled}
            error={timeError ? t.timeError : undefined} onChange={intervals => update(index, { intervals })} /></td>
          <td><div className={styles.actions}>
            <DmButton appearance="subtle" disabled={disabled || row.intervals.length >= 8} aria-label={`${t.add} · ${t.date} ${index + 1}`}
              onClick={() => update(index, { intervals: [...row.intervals, { from: row.intervals.at(-1)?.to ?? "09:00", to: "18:00" }] })}>{t.addPeriod}</DmButton>
            <DmButton appearance="subtle" icon={<Dismiss24Regular />} aria-label={`${t.removeDate} · ${index + 1}`} title={t.removeDate}
              disabled={disabled} onClick={() => onChange(value.filter((_, at) => at !== index))} />
          </div></td>
        </tr>;
      })}
    </DmTable> : null}
    <div className={styles.actions}><DmButton disabled={disabled || value.length >= 366} onClick={event => open(event.currentTarget)}>{t.addDate}</DmButton></div>
    <DmDialog open={dialogOpen} onOpenChange={setDialogOpen} onClosed={() => trigger.current?.focus()} mobileFullscreen size="calendar"
      title={editIndex === null ? t.addDate : locale === "ru" ? "Изменить исключение" : "Жеке күнді өзгерту"}
      footer={<span className={styles.text}>{t.dateRange}</span>}
      actions={<><DmButton onClick={() => setDialogOpen(false)}>{t.cancel}</DmButton><DmButton appearance="primary" disabled={disabled} onClick={apply}>{editIndex === null ? t.addToSchedule : locale === "ru" ? "Применить" : "Қолдану"}</DmButton></>}>
      {dialogOpen ? <div className={styles.dateEditor}>
        <DmCalendar value={date} onChange={setDate} min={bounds.min} max={bounds.max} locale={locale} disabled={disabled} />
        <div className={styles.dateDetails}>
          <DmField label={t.selectedDate} validationState={attempted && (!validDate || duplicate) ? "error" : "none"}
            validationMessage={attempted && duplicate ? t.duplicateDate : attempted && !validDate ? t.dateRange : undefined}>
            <p className={styles.text} aria-live="polite">{date ? formatDate(date) : locale === "ru" ? "Выберите день в календаре" : "Күнтізбеден күнді таңдаңыз"}</p>
          </DmField>
          <DmField label={t.dayMode}><div className={styles.modeChoices} role="group" aria-label={t.dayMode}>
            <DmAction variant="choice" aria-pressed={!working} disabled={disabled} onClick={() => setWorking(false)}>{t.closed}</DmAction>
            <DmAction variant="choice" aria-pressed={working} disabled={disabled} onClick={() => setWorking(true)}>{t.customHours}</DmAction>
          </div></DmField>
          {working ? <CalendarIntervals compact value={hours} onChange={setHours} locale={locale} label={t.customHours} disabled={disabled}
            error={attempted && !validHours ? t.timeError : undefined} /> : null}
          {working ? <DmButton appearance="subtle" disabled={disabled || hours.length >= 8} onClick={() => setHours([...hours, { from: hours.at(-1)?.to ?? "09:00", to: "18:00" }])}>{t.addPeriod}</DmButton> : null}
        </div>
      </div> : null}
    </DmDialog>
  </section>;
}
