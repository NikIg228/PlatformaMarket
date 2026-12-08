"use client";
import { Fragment } from "react";
import { DmButton, DmField, DmInput } from "@marketplace/ui";
import { calendarCopy, type CalendarLocale } from "./calendar-copy";
import { formatTimeInput, type IntervalDraft } from "./calendar-draft";
import styles from "./calendar.module.css";
import { Subtract24Regular } from "@fluentui/react-icons/svg/subtract";

export function CalendarIntervals({ value, onChange, disabled, label, error, locale, compact = false }: {
  value: IntervalDraft[]; onChange: (value: IntervalDraft[]) => void; disabled: boolean;
  label: string; error?: string; locale: CalendarLocale;
  compact?: boolean;
}) {
  const t = calendarCopy[locale];
  return <div className={compact ? styles.compactIntervals : styles.intervals}>
    {value.length === 0 ? <p className={styles.text}>{t.off}</p> : null}
    {value.map((interval, index) => <div key={index} className={styles.interval}>
      {(["from", "to"] as const).map(field => <Fragment key={field}>
      {compact && field === "to" ? <span className={styles.separator} aria-hidden="true">—</span> : null}
      <DmField className={compact ? styles.compactTime : styles.time} label={compact ? undefined : t[field]} validationState={error ? "error" : "none"}>
        <DmInput value={interval[field]} aria-label={`${label} · ${index + 1} · ${t[field]}`} aria-invalid={!!error}
          placeholder={field === "from" ? "09:00" : "18:00"} maxLength={5} inputMode="numeric" disabled={disabled}
          onChange={(_, data) => onChange(value.map((row, at) => at === index ? { ...row, [field]: formatTimeInput(data.value) } : row))} />
      </DmField></Fragment>)}
      <DmButton appearance={compact ? "subtle" : "secondary"} icon={compact ? <Subtract24Regular/> : undefined} title={`${t.remove} · ${label} · ${index + 1}`} disabled={disabled} aria-label={`${t.remove} · ${label} · ${index + 1}`} onClick={() => onChange(value.filter((_, at) => at !== index))}>{compact ? undefined : t.remove}</DmButton>
    </div>)}
    {error ? <DmField validationState="error" validationMessage={error} /> : null}
    {!compact ? <div className={styles.actions}><DmButton disabled={disabled || value.length >= 8} aria-label={`${t.add} · ${label}`}
      onClick={() => onChange([...value, { from: value.at(-1)?.to ?? "09:00", to: "18:00" }])}>{t.add}</DmButton></div> : null}
  </div>;
}
