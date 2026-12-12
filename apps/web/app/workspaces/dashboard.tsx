"use client";
import Link from "next/link";
import { useCallback } from "react";
import { DmButton } from "@marketplace/ui/controls";
import { ErrorState, LoadingState } from "@marketplace/ui/primitives";
import { useWorkspace } from "./workspace";
import { useResource } from "./use-resource";
import { ResourceStatus } from "./resource-status";
import styles from "./workspace.module.css";
import {SupplierDeliverySetup} from './supplier-delivery-setup';
import {withWorkspaceLocale, workspaceText} from './workspace-locale';

export default function Dashboard() {
  const { api, organizationId, locale } = useWorkspace();
  const t = (text: string) => workspaceText(locale, text);
  const href = (path: string) => withWorkspaceLocale(path, locale);
  const load = useCallback((signal: AbortSignal) => api.workspaceSummary({ signal }), [api, organizationId]);
  const resource = useResource(load, { intervalMs: 30_000 });
  return <div className={styles.stack}>
    <SupplierDeliverySetup/>

    <ResourceStatus resource={resource} />
    {resource.error && !resource.data ? <ErrorState presentation="page" description={resource.error} action={<DmButton onClick={() => void resource.refresh()}>{t("Повторить")}</DmButton>} /> : resource.initialLoading ? <LoadingState label={t("Загружаем сводку")} /> : null}
    <div className={styles.cards}>
      <section className={styles.panel}>
        <h2>{t("Заказы за всё время")}</h2>
        {resource.data ? <p className={styles.metric}>{resource.data.orders}</p> : null}
        <Link href={href("/supplier/orders")}>{t("Открыть заказы")} →</Link>
        <p><Link href={href("/supplier/analytics")}>{t("Аналитика продаж и комиссии")} →</Link></p>
      </section>
      <section className={styles.panel}>
        <h2>{t("Товары")}</h2>
        {resource.data ? <><p className={styles.metric}>{resource.data.offers}</p><p>{t("В каталоге")}: {resource.data.publishedOffers}</p></> : null}
        <Link href={href("/supplier/products")}>{t("Управлять товарами")} →</Link>
      </section>
    </div>
    <Link href={href("/supplier/settings")}>{t("Реквизиты, склады и настройки организации")}</Link>
  </div>;
}
