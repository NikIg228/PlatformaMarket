"use client";
import { DmTabList } from "@marketplace/ui/controls";
import { ActionFeedback } from "@marketplace/ui";
import { useState } from "react";
import { DmButton, DmDropdown, EmptyState, LoadingState } from "@marketplace/ui";
import { Tab } from "@fluentui/react-components";
import type { NotificationInboxItem } from "@marketplace/schemas";
import { useWorkspace } from "./workspace";
import { PermissionBoundary } from "./permission-boundary";
import { useNotificationInbox } from "./use-notification-inbox";
import { NotificationItems, notificationCategories } from "./notification-items";
import { workspaceText } from "./workspace-locale";
import styles from "./notifications.module.css";

export default function Notifications() { return <PermissionBoundary required={["notification.view"]}><NotificationList /></PermissionBoundary>; }
function NotificationList() {
  const { role, locale } = useWorkspace();
  const t = (text: string) => workspaceText(locale, text);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [category, setCategory] = useState<NotificationInboxItem["category"]>();
  const inbox = useNotificationInbox({ unreadOnly, category });
  return <section className={styles.history} aria-label={t("История уведомлений")}>
    <div className={styles.toolbar}><DmTabList selectedValue={unreadOnly ? "unread" : "all"} onTabSelect={(_, value) => setUnreadOnly(value.value === "unread")} aria-label={t("Показать уведомления")}><Tab value="all">{t("Все")}</Tab><Tab value="unread">{t("Непрочитанные")}{inbox.data?.unreadCount ? ` (${inbox.data.unreadCount})` : ""}</Tab></DmTabList>
      <div className={styles.category}><DmDropdown aria-label={t("Категория уведомлений")} value={category ?? ""} onChange={(_, data) => setCategory(data.value ? data.value as NotificationInboxItem["category"] : undefined)}><option value="">{t("Все категории")}</option>{Object.entries(notificationCategories).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}</DmDropdown></div>
      <div className={styles.toolbarActions}><DmButton disabled={inbox.busy || !inbox.data?.unreadCount} onClick={() => void inbox.markRead()}>{t("Прочитать все")}</DmButton></div>
    </div>
    <p className={styles.scope}>{t("Общие уведомления отмечаются прочитанными для организации. Личные — только для вас. «Прочитать все» включает все категории и ранее загруженные события за пределами списка.")}</p>
    {inbox.error ? <ActionFeedback tone="error" description={t(inbox.error)} action={<DmButton onClick={() => void inbox.refresh()}>{t("Повторить")}</DmButton>} /> : null}
    {inbox.newEvents ? <DmButton className={styles.newEvents} onClick={() => void inbox.refresh()}>{t("Есть новые уведомления — показать")}</DmButton> : null}
    {inbox.loading && !inbox.data ? <LoadingState label={t("Загружаем уведомления")} /> : inbox.data?.items.length ? <NotificationItems items={inbox.data.items} role={role} locale={locale} busy={inbox.busy} onRead={item => void inbox.markRead(item)} /> : !inbox.error ? <EmptyState title={t(unreadOnly ? "Непрочитанных уведомлений нет" : "Уведомлений пока нет")} description={t(category ? "Попробуйте другую категорию." : "Здесь появятся изменения заказов, документов и переписки.")} /> : null}
    {inbox.data?.nextCursor ? <div className={styles.loadMore}><DmButton disabled={inbox.loading} onClick={() => void inbox.more()}>{inbox.loading ? <LoadingState presentation="inline" label={t("Загружаем уведомления")} /> : t("Показать ещё")}</DmButton></div> : null}
  </section>;
}
