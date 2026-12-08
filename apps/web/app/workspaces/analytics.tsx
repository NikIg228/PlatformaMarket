"use client";
import { useCallback } from "react";
import { CommerceAnalytics } from "@marketplace/ui/commerce-analytics";
import { CommissionPackages } from "@marketplace/ui/commission-packages";
import type { CommerceAnalyticsQuery } from "@marketplace/schemas";
import { useWorkspace } from "./workspace";
export default function Analytics() {
  const { api, role, locale } = useWorkspace();
  const load = useCallback((query: CommerceAnalyticsQuery, signal: AbortSignal) => api.commerceAnalytics(query, { signal }), [api]);
  return <>
    {role === "supplier" ? <CommissionPackages api={api} /> : null}
    <CommerceAnalytics load={load} role={role} locale={locale} orderHref={id => `/${role}/orders/${id}${locale === "kk" ? "?lang=kk" : ""}`} />
  </>;
}
