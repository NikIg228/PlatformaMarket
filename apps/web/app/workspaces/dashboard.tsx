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

export default function Dashboard() {
  const { api, organizationId } = useWorkspace();
  const load = useCallback((signal: AbortSignal) => api.workspaceSummary({ signal }), [api, organizationId]);
  const resource = useResource(load, { intervalMs: 30_000 });
  return <div className={styles.stack}>
    <SupplierDeliverySetup/>

    <ResourceStatus resource={resource} />
    {resource.error && !resource.data ? <ErrorState presentation="page" description={resource.error} action={<DmButton onClick={() => void resource.refresh()}>Повторить</DmButton>} /> : resource.initialLoading ? <LoadingState label="Загружаем сводку" /> : null}
    <div className={styles.cards}>
      <section className={styles.panel}>
        <h2>Заказы за всё время</h2>
        {resource.data ? <p className={styles.metric}>{resource.data.orders}</p> : null}
        <Link href="/supplier/orders">Открыть заказы →</Link>
        <p><Link href="/supplier/analytics">Аналитика продаж и комиссии →</Link></p>
      </section>
      <section className={styles.panel}>
        <h2>Товары</h2>
        {resource.data ? <><p className={styles.metric}>{resource.data.offers}</p><p>В каталоге: {resource.data.publishedOffers}</p></> : null}
        <Link href="/supplier/products">Управлять товарами →</Link>
      </section>
    </div>
    <Link href="/supplier/settings">Реквизиты, склады и настройки организации</Link>
  </div>;
}
