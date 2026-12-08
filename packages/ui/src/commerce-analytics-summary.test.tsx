import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { CommerceAnalyticsResponse } from "@marketplace/schemas";
import { AnalyticsSummary } from "./commerce-analytics-summary";

vi.mock("@fluentui/react-components", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(import.meta.url)("@fluentui/react-components");
});
const data: CommerceAnalyticsResponse = {
  period: { from: "2026-11-01", to: "2026-11-19", timezone: "Asia/Qyzylorda", boundary: "FROM_INCLUSIVE_TO_EXCLUSIVE" },
  dataset: "BUSINESS", currency: "KZT", generatedAt: "2026-11-18", commissionRateBps: 1000, commissionRuleVersion: "GOODS_RECEIPT_V1",
  totals: { createdOrders: 3, confirmedOrders: 2, receivedOrders: 1, fulfilledOrders: 1, cancelledOrders: 0, refusedPriceOrders: 0, refusedStockOrders: 0, refusedOtherOrders: 0,
    createdGoodsMinor: "100000", confirmedGoodsMinor: "80000", receivedGoodsMinor: "60000", returnedGoodsMinor: "10000", netReceivedGoodsMinor: "50000", preliminaryCommissionMinor: "8000", accruedCommissionMinor: "5000", collectedCommissionMinor: null, commissionDebtMinor: null },
  repeatBuyers30Days: 1, repeatBuyers60Days: 2, overdueShipmentsAsOfNow: 1,
  coverage: { historyComplete: false, note: "История ограничена.", untrackedOrdersInPeriod: 2 },
  organizations: [], organizationsTruncated: false, events: [], totalEvents: 0, page: 1, pageSize: 25,
};
describe("analytics uses the participant's task", () => {
  it("keeps purchasing totals and delivery attention without platform commission metrics", () => {
    const html = renderToStaticMarkup(<AnalyticsSummary data={data} clinic operator={false} locale="ru" />);
    expect(html).toContain("Стоимость полученных товаров");
    expect(html).toContain("Просроченные поставки сейчас");
    expect(html).not.toContain("Предварительная комиссия");
    expect(html).not.toContain("Повторные покупатели");
    expect(html).toContain("Стоимость подтверждённых товаров");
  });
  it("preserves supplier obligations and reports untracked commission honestly", () => {
    const html = renderToStaticMarkup(<AnalyticsSummary data={data} clinic={false} operator={false} locale="ru" />);
    expect(html).toContain("Начисление / корректировка комиссии");
    expect(html).toContain("Поступление комиссии и задолженность пока не учитываются.");
    expect(html).not.toContain("Не учитывается</dd>");
  });
  it("localizes summary and coverage for Kazakh", () => {
    const html = renderToStaticMarkup(<AnalyticsSummary data={data} clinic={false} operator={false} locale="kk" />);
    expect(html).toContain("Алынған тауарлардың құны");
    expect(html).toContain("Кезеңдегі тапсырыстар");
    expect(html).not.toContain("История ограничена");
    expect(html).not.toContain("Стоимость");
  });
});
