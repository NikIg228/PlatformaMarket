"use client";
import Link from "next/link";
import { useCallback } from "react";
import { DmButton, EmptyState, ErrorState, LoadingState, formatDate, formatMoney, orderItemCount } from "@marketplace/ui";
import type { CartResponse } from "@marketplace/schemas";
import { useWorkspace } from "./workspace";
import { useResource } from "./use-resource";
import { ResourceStatus } from "./resource-status";
import styles from "./orders.module.css";

export function visiblePurchaseDrafts(carts: CartResponse[], query: string) {
  const term = query.trim().toLocaleLowerCase("ru");
  return carts.filter(cart => cart.status === "DRAFT" && !cart.checkout && (!term || cart.items.some(item =>
    `${item.offer?.supplier?.organization.displayName ?? ""} ${item.offer?.productVariant?.product.canonicalName ?? ""}`.toLocaleLowerCase("ru").includes(term))));
}

export function PurchaseDrafts({ query }: { query: string }) {
  const { api, organizationId } = useWorkspace();
  const load = useCallback(() => api.listCarts(organizationId), [api, organizationId]);
  const resource = useResource(load, { intervalMs: 30_000 });
  const drafts = visiblePurchaseDrafts(resource.data ?? [], query);
  const supplier = (cart: CartResponse) => cart.items[0]?.offer?.supplier?.organization.displayName ?? "Заказ поставщику";
  const amount = (cart: CartResponse) => formatMoney(cart.items.reduce((sum, item) => sum + BigInt(item.totalPriceMinor), BigInt(0)).toString(), cart.currency);
  const link = (cart: CartResponse) => `/clinic/purchase/${cart.id}`;
  return <>
    <ResourceStatus resource={resource}/>
    {resource.initialLoading ? <LoadingState label="Загружаем черновики…"/> : resource.error && !resource.data ? <ErrorState description={resource.error} action={<DmButton onClick={() => void resource.refresh()}>Повторить</DmButton>}/> : !drafts.length ? <EmptyState title={query ? "Черновики не найдены" : "Черновиков пока нет"} description={query ? "Попробуйте изменить запрос." : "Незавершённые покупки сохраняются здесь."}/> : <>
      <table className={styles.table}><caption className={styles.srOnly}>Черновики заказов</caption><thead><tr><th>Поставщик</th><th>Создан</th><th>Состав</th><th className={styles.money}>Сумма</th><th><span className={styles.srOnly}>Действие</span></th></tr></thead><tbody>{drafts.map(cart => <tr key={cart.id}><td><Link className={styles.number} href={link(cart)}>{supplier(cart)}</Link></td><td>{formatDate(cart.createdAt)}</td><td>{orderItemCount(cart.items.length)}</td><td className={styles.money}>{amount(cart)}</td><td><DmButton as="a" href={link(cart)}>Продолжить</DmButton></td></tr>)}</tbody></table>
      <div className={styles.cards}>{drafts.map(cart => <article className={styles.card} key={cart.id}><Link className={styles.number} href={link(cart)}>{supplier(cart)}</Link><strong>{amount(cart)}</strong><div className={styles.cardBottom}><small>{formatDate(cart.createdAt)} · {orderItemCount(cart.items.length)}</small><DmButton as="a" href={link(cart)}>Продолжить</DmButton></div></article>)}</div>
    </>}
  </>;
}
