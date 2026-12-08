"use client";
import { useEffect, useMemo, useState } from "react";
import { commerceAnalyticsQuerySchema, type CommerceAnalyticsQuery, type CommerceAnalyticsResponse } from "@marketplace/schemas";
import { DmButton } from "./actions";
import { DmField, DmInput } from "./controls";
import { DmDropdown } from "./dm-dropdown";
import { EmptyState, ErrorState, LoadingState } from "./primitives";
import { formatMoney } from "./money";
import { analyticsDateRange } from "./commerce-analytics-date";
import { analyticsText, type AnalyticsLocale } from "./commerce-analytics-copy";
import { AnalyticsSummary } from "./commerce-analytics-summary";

type Props = { load: (query: CommerceAnalyticsQuery, signal: AbortSignal) => Promise<CommerceAnalyticsResponse>; orderHref: (id: string) => string; operator?: boolean; role?: "clinic" | "supplier"; locale?: AnalyticsLocale };
const kinds: Record<string, string> = { CREATED: "Оформлен", CONFIRMED: "Подтверждён", RECEIVED: "Получен товар", RETURNED: "Возвращён товар", FULFILLED: "Исполнен", CANCELLED: "Отменён", REFUSED_PRICE: "Отказ: цена", REFUSED_STOCK: "Отказ: остаток", REFUSED_OTHER: "Отказ: другое" };
const datasets = { BUSINESS: "Рабочие", DEMO: "Демонстрационные", TEST: "Тестовые", UNCLASSIFIED: "Не классифицированы" } as const;
function today() { return new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10); }
export function CommerceAnalytics({ load, orderHref, operator = false, role = "supplier", locale = "ru" }: Props) {
  const t = (text: string) => analyticsText(locale, text), clinic = !operator && role === "clinic";
  const [from, setFrom] = useState(() => today().slice(0, 8) + "01"), [through, setThrough] = useState(today);
  const [timezone, setTimezone] = useState<"Asia/Qyzylorda" | "UTC">("Asia/Qyzylorda");
  const [dataset, setDataset] = useState<CommerceAnalyticsQuery["dataset"]>("BUSINESS");
  const [organizationId, setOrganizationId] = useState<string>(), [page, setPage] = useState(1), [revision, setRevision] = useState(0);
  const [data, setData] = useState<CommerceAnalyticsResponse | null>(null), [error, setError] = useState(false), [loading, setLoading] = useState(false);
  const parsed = useMemo(() => commerceAnalyticsQuerySchema.safeParse({ ...analyticsDateRange(from, through, timezone), timezone, dataset, organizationId, page, pageSize: 25 }), [from, through, timezone, dataset, organizationId, page]);
  useEffect(() => {
    setData(null); setError(false);
    if (!parsed.success) { setLoading(false); return; }
    const controller = new AbortController(); setLoading(true);
    void load(parsed.data, controller.signal).then(result => { if (!controller.signal.aborted) setData(result); }).catch(() => {
      if (!controller.signal.aborted) setError(true);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [load, parsed, revision]);
  const filter = (change: () => void) => { change(); setPage(1); };
  return <section aria-label={t("Аналитика заказов")} lang={locale} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "var(--dm-space-6)", minWidth: 0 }}>
    <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--dm-space-3)", alignItems: "end" }}>
      <DmField label={t("С даты")}><DmInput type="date" value={from} onChange={(_, value) => filter(() => setFrom(value.value))} /></DmField>
      <DmField label={t("По дату включительно")}><DmInput type="date" value={through} onChange={(_, value) => filter(() => setThrough(value.value))} /></DmField>
      <DmField label={t("Часовой пояс")}><DmDropdown value={timezone} onChange={(_, value) => filter(() => setTimezone(value.value as typeof timezone))}><option value="Asia/Qyzylorda">{t("Кызылорда (UTC+5)")}</option><option value="UTC">UTC</option></DmDropdown></DmField>
      {operator ? <DmField label={t("Набор данных")}><DmDropdown value={dataset} onChange={(_, value) => filter(() => setDataset(value.value as typeof dataset))}>{Object.entries(datasets).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}</DmDropdown></DmField> : null}
      {organizationId ? <DmButton onClick={() => filter(() => setOrganizationId(undefined))}>{t("Все организации")}</DmButton> : null}
    </div>
    {!parsed.success ? <p role="alert">{t("Выберите даты: окончание не раньше начала, период не больше 93 дней.")}</p> : null}
    {loading ? <LoadingState label={t("Загружаем аналитику…")} /> : null}
    {error ? <ErrorState description={t("Не удалось загрузить аналитику. Проверьте соединение и повторите попытку.")} action={<DmButton onClick={() => setRevision(value => value + 1)}>{t("Повторить загрузку")}</DmButton>} /> : null}
    {data ? <>
      {!operator ? <p>{t("Рабочие заказы за выбранный период. Тестовые и демонстрационные данные не включены.")}</p> : null}
      <AnalyticsSummary data={data} clinic={clinic} operator={operator} locale={locale} />
      {operator ? <div><h2>{t("Организации")}</h2><p>{t("Одна сделка видна у обеих сторон. Строки сторон не суммируются повторно в общий оборот.")}</p>
        <div style={{ overflowX: "auto" }} tabIndex={0} role="region" aria-label={t("Оборот организаций")}><table style={{ width: "100%", borderSpacing: "var(--dm-space-3) var(--dm-space-2)" }}><thead><tr><th scope="col">{t("Организация")}</th><th scope="col">{t("Сторона")}</th><th scope="col">{t("Стоимость оформленных товаров")}</th><th scope="col">{t("Получение минус возвраты")}</th><th scope="col">{t("Комиссия")}</th></tr></thead><tbody>
          {data.organizations.map(row => <tr key={`${row.organizationId}:${row.side}`}><th scope="row"><DmButton appearance="subtle" onClick={() => filter(() => setOrganizationId(row.organizationId))}>{row.name}</DmButton></th><td>{t(row.side === "BUYER" ? "Покупатель" : "Поставщик")}</td><td>{formatMoney(row.totals.createdGoodsMinor, "KZT")}</td><td>{formatMoney(row.totals.netReceivedGoodsMinor, "KZT")}</td><td>{formatMoney(row.totals.accruedCommissionMinor, "KZT")}</td></tr>)}
        </tbody></table></div>{data.organizationsTruncated ? <p>{t("Показаны первые 200 разрезов. Сократите период.")}</p> : null}
      </div> : null}
      <div><h2>{t("События заказов")}</h2>{data.totalEvents === 0 ? <EmptyState title={t("Нет событий за этот период")} description={t("Измените даты. Старые заказы могут не иметь истории аналитики.")} /> : <>
        <div style={{ overflowX: "auto" }} tabIndex={0} role="region" aria-label={t("События заказов")}><table style={{ width: "100%", borderSpacing: "var(--dm-space-3) var(--dm-space-2)" }}><thead><tr><th scope="col">{t("Дата")}</th><th scope="col">{t("Заказ")}</th><th scope="col">{t("Событие")}</th><th scope="col">{t("Стоимость товаров")}</th>{!clinic ? <th scope="col">{t("Комиссия")}</th> : null}</tr></thead><tbody>{data.events.map(event => <tr key={event.id}><td>{new Intl.DateTimeFormat(locale === "kk" ? "kk-KZ" : "ru-KZ", { dateStyle: "short", timeStyle: "short", timeZone: data.period.timezone }).format(new Date(event.occurredAt))}</td><td><a href={orderHref(event.orderId)}>{event.orderNumber}</a></td><td>{t(kinds[event.kind] ?? event.kind)}</td><td>{formatMoney(event.goodsAmountMinor, "KZT")}</td>{!clinic ? <td>{formatMoney(event.commissionAmountMinor, "KZT")}</td> : null}</tr>)}</tbody></table></div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--dm-space-3)", alignItems: "center" }}><DmButton disabled={page <= 1} onClick={() => setPage(value => value - 1)}>{t("Предыдущие события")}</DmButton><span>{t("Страница")} {page} · {t("событий")} {data.totalEvents}</span><DmButton disabled={page * data.pageSize >= data.totalEvents} onClick={() => setPage(value => value + 1)}>{t("Следующие события")}</DmButton></div>
      </>}</div>
    </> : null}
  </section>;
}
