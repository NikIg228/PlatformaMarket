import type { CommerceAnalyticsResponse } from "@marketplace/schemas";
import { DmDisclosureSummary } from "./controls";
import { formatMoney } from "./money";
import { analyticsText, type AnalyticsLocale } from "./commerce-analytics-copy";

export function AnalyticsMetrics({ rows, locale }: { rows: [string, string | number][]; locale: AnalyticsLocale }) {
  return <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))", gap: "var(--dm-space-4)", margin: 0 }}>
    {rows.map(([label, value]) => <div key={label}><dt>{analyticsText(locale, label)}</dt><dd style={{ margin: "var(--dm-space-2) 0 0", fontSize: "var(--dm-font-size-title)", fontWeight: "var(--dm-font-weight-semibold)", overflowWrap: "anywhere" }}>{value}</dd></div>)}
  </dl>;
}

export function AnalyticsSummary({ data, clinic, operator, locale }: { data: CommerceAnalyticsResponse; clinic: boolean; operator: boolean; locale: AnalyticsLocale }) {
  const t = (text: string) => analyticsText(locale, text), v = data.totals;
  const money = (value: string) => formatMoney(value, "KZT");
  return <>
    <AnalyticsMetrics locale={locale} rows={[
      ["Стоимость полученных товаров", money(v.receivedGoodsMinor)], ["Стоимость возвращённых товаров", money(v.returnedGoodsMinor)],
      ["Получение минус возвраты", money(v.netReceivedGoodsMinor)], ["Просроченные поставки сейчас", data.overdueShipmentsAsOfNow],
    ]} />
    <details><DmDisclosureSummary>{t("Заказы за период")}</DmDisclosureSummary>
      <AnalyticsMetrics locale={locale} rows={[
        ["Создано заказов", v.createdOrders], ["Стоимость оформленных товаров", money(v.createdGoodsMinor)],
        ["Подтверждено заказов", v.confirmedOrders], ["Стоимость подтверждённых товаров", money(v.confirmedGoodsMinor)],
        ["Заказов с получением", v.receivedOrders], ["Исполнено заказов", v.fulfilledOrders], ["Отменено заказов", v.cancelledOrders],
        ["Отказы: цена / остаток / другое", `${v.refusedPriceOrders} / ${v.refusedStockOrders} / ${v.refusedOtherOrders}`],
      ]} />
    </details>
    {!clinic ? <section aria-label={t("Комиссия")}>
      <h2>{t("Комиссия")}</h2>
      <AnalyticsMetrics locale={locale} rows={[["Предварительная комиссия", money(v.preliminaryCommissionMinor)], ["Начисление / корректировка комиссии", money(v.accruedCommissionMinor)]]} />
      <p>{t("Комиссия 10% с полученного товара после скидок, с корректировкой возвратов.")}</p>
      <p>{t("Поступление комиссии и задолженность пока не учитываются.")}{operator ? ` ${t("Оборот не является доходом площадки.")}` : ""}</p>
      <p>{t("Повторные покупатели за 30 / 60 дней")}: {data.repeatBuyers30Days} / {data.repeatBuyers60Days}</p>
    </section> : null}
    <details><DmDisclosureSummary>{t("Границы отчёта")}</DmDisclosureSummary>
      {locale === "ru" ? <p>{data.coverage.note}</p> : <>{!data.coverage.historyComplete ? <p>{t("История до включения учёта не восстановлена. Повторные покупки учитывают только известные события исполнения.")}</p> : null}<p>{t("Задержки учитывают отправленные, не полученные поставки с истёкшим сроком доставки на момент отчёта.")}</p></>}
      <p>{t("Заказов периода без событий оформления")}: {data.coverage.untrackedOrdersInPeriod}</p>
    </details>
  </>;
}
