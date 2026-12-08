"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { supplierCalendarDateIssues, type SaveSupplierCalendar, type SupplierCalendarResponse } from "@marketplace/schemas";
import { DmButton, DmDropdown, DmFeedback, DmField, DmHeading, DmSurface, DmTable,
  ErrorState, LoadingState, errorMessage, useSaveToast, useUnsavedChanges } from "@marketplace/ui";
import { useWorkspace } from "./workspace";
import { useResource } from "./use-resource";
import { calendarCopy, type CalendarLocale } from "./calendar-copy";
import { calendarDraft, parseCalendarDraft } from "./calendar-draft";
import { CalendarExceptions } from "./calendar-exceptions";
import { CalendarIntervals } from "./calendar-intervals";
import styles from "./calendar.module.css";
import { workspaceText } from "./workspace-locale";

export function SettingsCalendar({ onDirtyChange, locale }: { onDirtyChange: (dirty: boolean) => void; locale: CalendarLocale }) {
  const { api, organizationId } = useWorkspace(), t = calendarCopy[locale];
  const load = useCallback(() => api.getSupplierCalendar(), [api]);
  const resource = useResource(load, { automatic: false });
  if (!resource.data) return resource.error ? <ErrorState presentation="page" title={workspaceText(locale, "Не удалось загрузить календарь")} description={locale === "ru" ? resource.error : workspaceText(locale, "Повторите попытку. Сохранённый календарь не изменён.")} action={<DmButton onClick={() => void resource.refresh()}>{t.retry}</DmButton>} /> : <LoadingState label={t.loading} />;
  return <CalendarEditor key={organizationId} initial={resource.data} onDirtyChange={onDirtyChange} locale={locale} />;
}

function CalendarEditor({ initial, onDirtyChange, locale }: {
  initial: SupplierCalendarResponse; onDirtyChange: (dirty: boolean) => void; locale: CalendarLocale;
}) {
  const { api } = useWorkspace(), notify = useSaveToast(), t = calendarCopy[locale];
  const [saved, setSaved] = useState(initial), [draft, setDraft] = useState(() => calendarDraft(initial.calendar));
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [issues, setIssues] = useState<string[]>([]);
  const lock = useRef(false), alive = useRef(true), form = useRef<HTMLFormElement>(null);
  const retry = useRef<{ signature: string; input: SaveSupplierCalendar } | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(calendarDraft(saved.calendar));
  const disabled = busy || !saved.canEdit;
  useUnsavedChanges(dirty || busy, workspaceText(locale, "Есть несохранённые изменения. Покинуть страницу?"));
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { onDirtyChange(dirty || busy); return () => onDirtyChange(false); }, [dirty, busy, onDirtyChange]);
  async function save() {
    if (lock.current || !saved.canEdit) return;
    const parsed = parseCalendarDraft(draft);
    if (!parsed.success) {
      setIssues(parsed.error.issues.map(issue => issue.path.join(".")));
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    const dateIssues = supplierCalendarDateIssues(parsed.data, saved.calendar.exceptions);
    if (dateIssues.length) {
      setIssues(dateIssues.map(index => `exceptions.${index}.dateRange`));
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    const signature = JSON.stringify({ ...parsed.data, expectedVersion: saved.version });
    if (retry.current?.signature !== signature) retry.current = { signature, input: { ...parsed.data, expectedVersion: saved.version, idempotencyKey: crypto.randomUUID() } };
    lock.current = true; setBusy(true); setError(""); setIssues([]);
    try {
      const result = await api.saveSupplierCalendar(retry.current.input);
      if (!alive.current) return;
      setSaved(result); setDraft(calendarDraft(result.calendar)); retry.current = null; notify(t.saved);
    } catch (cause) { if (alive.current) setError(errorMessage(cause)); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  async function reload() {
    if (lock.current || (dirty && !window.confirm(t.confirm))) return;
    lock.current = true; setBusy(true);
    try {
      const result = await api.getSupplierCalendar();
      if (!alive.current) return;
      setSaved(result); setDraft(calendarDraft(result.calendar)); retry.current = null; setError(""); setIssues([]);
    } catch (cause) { if (alive.current) setError(errorMessage(cause)); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  const hasIssue = (path: string) => issues.some(issue => issue === path || issue.startsWith(`${path}.`));
  const zones = [...new Set(["Asia/Almaty", "Asia/Qyzylorda", "Asia/Aqtobe", "Asia/Aqtau", "Asia/Atyrau", "Asia/Oral", "Asia/Qostanay", draft.timezone])];
  return <DmSurface className={styles.card} lang={locale}>
    <form ref={form} className={styles.form} onSubmit={event => { event.preventDefault(); void save(); }}>
    <div className={styles.toolbar}>
    <DmHeading title={t.title} description={t.intro} />
      <DmField className={styles.zone} label={t.zone} validationState={hasIssue("timezone") ? "error" : "none"}>
        <DmDropdown value={draft.timezone} disabled={disabled} onChange={(_, data) => setDraft(value => ({ ...value, timezone: data.value }))}>
          {zones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
        </DmDropdown>
      </DmField>
    </div>
    {!saved.canEdit ? <DmFeedback presentation="note" tone="neutral" title={t.title} description={t.readonly} /> : null}
      <section className={styles.section} aria-label={t.week}>
        {issues.includes("week") ? <DmField validationState="error" validationMessage={t.validation} /> : null}
        <DmTable className={styles.weekTable} caption={t.week} columns={[{key:'day',label:locale==='kk'?'Күн':'День'},{key:'periods',label:locale==='kk'?'Қабылдау кезеңдері':'Периоды приёма'},{key:'actions',label:locale==='kk'?'Әрекеттер':'Действия'}]}>
        {draft.week.map((day, index) => <tr key={day.day}>
          <td><strong>{t.days[day.day - 1]}</strong></td>
          <td><CalendarIntervals compact value={day.intervals} label={t.days[day.day - 1]!} locale={locale} disabled={disabled}
            error={hasIssue(`week.${index}`) ? t.timeError : undefined}
            onChange={intervals => setDraft(value => ({ ...value, week: value.week.map(row => row.day === day.day ? { ...row, intervals } : row) }))} /></td>
          <td><DmButton appearance="subtle" disabled={disabled||day.intervals.length>=8} aria-label={`${t.add} · ${t.days[day.day-1]}`}
            onClick={()=>setDraft(value=>({...value,week:value.week.map(row=>row.day===day.day?{...row,intervals:[...row.intervals,{from:row.intervals.at(-1)?.to??'09:00',to:'18:00'}]}:row)}))}>{locale==='kk'?'+ Кезең':'+ Период'}</DmButton></td>
        </tr>)}</DmTable>
      </section>
      <CalendarExceptions value={draft.exceptions} timezone={draft.timezone} issues={issues} disabled={disabled} locale={locale}
        onChange={exceptions => setDraft(value => ({ ...value, exceptions }))} />
      {issues.length ? <DmFeedback presentation="note" tone="danger" title={t.invalid} description={t.validation} alert /> : null}
      {error ? <DmFeedback presentation="note" tone="danger" title={t.error} description={locale === "ru" ? `${error} ${t.draftKept}` : t.draftKept} alert
        action={<DmButton disabled={busy} onClick={() => void reload()}>{t.reload}</DmButton>} /> : null}
      <div className={styles.saveActions}><DmButton type="submit" appearance="primary" disabled={disabled || (!dirty && saved.source !== "DEFAULT")}>{busy ? t.saving : t.save}</DmButton></div>
    </form>
  </DmSurface>;
}
