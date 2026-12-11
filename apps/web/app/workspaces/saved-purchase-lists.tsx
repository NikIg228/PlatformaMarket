"use client";

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { MarketplaceApiError } from "@marketplace/api-client";
import { createSavedListSchema, parseOrderQuantity, type SavedList } from "@marketplace/schemas";
import { DmButton, DmFeedback, DmField, DmInput, DmSelect, EmptyState, ErrorState, LoadingState, Section, errorMessage, usePermissions } from "@marketplace/ui";
import { useResource } from "./use-resource";
import { useWorkspace } from "./workspace";
import styles from "./saved-purchase-lists.module.css";

type SavedItem = SavedList["items"][number];

export default function SavedPurchaseLists() {
  const { api, organizationId } = useWorkspace();
  const router = useRouter();
  const has = usePermissions();
  const canRead = has("catalog.product.view");
  const canWrite = canRead && has("order.create");
  const loadLists = useCallback((signal: AbortSignal) => canRead ? api.listSavedPurchaseLists(signal) : Promise.resolve([]), [api, canRead]);
  const loadCart = useCallback(async (signal: AbortSignal) => canWrite ? (await api.workspaceCarts({ limit: 1 }, { signal })).current : null, [api, canWrite]);
  const lists = useResource(loadLists);
  const cart = useResource(loadCart);
  const [selectedListId, setSelectedListId] = useState("");
  const [selectedCartItemId, setSelectedCartItemId] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState<{ tone: "error" | "success"; message: string } | null>(null);
  const pendingCreate = useRef<{ name: string; requestId: string } | null>(null);
  const pendingPurchase = useRef(new Map<string, string>());
  const inFlight = useRef(false);
  const availableLists = lists.data ?? [];
  const activeList = availableLists.find(list => list.id === selectedListId) ?? availableLists[0];
  const cartItems = cart.data?.items ?? [];
  const activeCartItem = cartItems.find(item => item.id === selectedCartItemId) ?? cartItems[0];
  const listInput = createSavedListSchema.safeParse({ name });

  async function perform(action: string, execute: () => Promise<void>) {
    if (inFlight.current || !canWrite || lists.error) return;
    inFlight.current = true;
    setBusy(action);
    setFeedback(null);
    try { await execute(); }
    catch (cause) {
      if (cause instanceof MarketplaceApiError && (cause.status === 401 || cause.status === 403)) await lists.refresh();
      setFeedback({ tone: "error", message: errorMessage(cause) });
    } finally {
      inFlight.current = false;
      setBusy("");
    }
  }

  function create() {
    if (!listInput.success) return;
    const draft = listInput.data;
    void perform("create", async () => {
      if (pendingCreate.current?.name !== draft.name) pendingCreate.current = { name: draft.name, requestId: crypto.randomUUID() };
      const list = await api.createSavedPurchaseList({ ...draft, requestId: pendingCreate.current.requestId });
      pendingCreate.current = null;
      setSelectedListId(list.id);
      setName("");
      setFeedback({ tone: "success", message: "Список создан." });
      await lists.refreshAfterWrite();
    });
  }

  function saveItem() {
    if (!activeList || !activeCartItem) return;
    const quantity = parseOrderQuantity(activeCartItem.quantity);
    if (!quantity) return;
    void perform("save-item", async () => {
      await api.savePurchaseListItem(activeList.id, { offerId: activeCartItem.offerId, quantity });
      setFeedback({ tone: "success", message: "Позиция сохранена в списке." });
      await lists.refreshAfterWrite();
    });
  }

  function remove(item: SavedItem) {
    void perform(`remove:${item.id}`, async () => {
      await api.removePurchaseListItem(item.listId, item.id);
      setFeedback({ tone: "success", message: "Позиция удалена из списка." });
      await lists.refreshAfterWrite();
    });
  }

  function purchase(item: SavedItem) {
    const quantity = parseOrderQuantity(item.quantity);
    if (!quantity || !item.offer) return;
    void perform(`purchase:${item.id}`, async () => {
      const key = `${item.id}:${item.quantity}`;
      const requestId = pendingPurchase.current.get(key) ?? crypto.randomUUID();
      pendingPurchase.current.set(key, requestId);
      try {
        const draft = await api.createPurchaseDraft(organizationId, { requestId, offerId: item.offerId, quantity });
        router.push(`/clinic/purchase/${draft.id}`);
      } catch (cause) {
        if (cause instanceof MarketplaceApiError && (cause.status === 404 || cause.status === 409)) {
          await lists.refresh();
          throw new Error("Покупка пока недоступна. Проверьте наличие и условия предложения.");
        }
        throw cause;
      }
    });
  }

  return <div className={styles.page}>
    {!canRead ? <ErrorState title="Нет доступа к спискам закупок" description="Для просмотра требуется доступ к каталогу клиники." /> : lists.error ? <ErrorState title="Не удалось открыть списки" description={lists.error} action={<DmButton onClick={() => void lists.refresh()}>Повторить</DmButton>} /> : lists.initialLoading ? <LoadingState label="Загружаем списки закупок…" /> : <>
      {feedback ? <DmFeedback presentation="note" tone={feedback.tone === "error" ? "danger" : "success"} title={feedback.tone === "error" ? "Действие не выполнено" : "Сохранено"} description={feedback.message} /> : null}
      <div className={styles.twoColumns}>
        <Section title="Мои списки">
          <div className={styles.body}>
            {availableLists.length && activeList ? <DmField label="Список закупок">
              <DmSelect value={activeList.id} disabled={Boolean(busy)} onChange={(_, data) => setSelectedListId(data.value)}>
                {availableLists.map(list => <option value={list.id} key={list.id}>{list.name}</option>)}
              </DmSelect>
            </DmField> : <EmptyState title="Списков пока нет" description="Сохраняйте позиции из корзины для повторных закупок." />}
            {canWrite ? <form className={styles.form} onSubmit={event => { event.preventDefault(); create(); }}>
              <DmField label="Название нового списка" required><DmInput value={name} maxLength={120} disabled={Boolean(busy)} onChange={(_, data) => setName(data.value)} /></DmField>
              <DmButton type="submit" appearance="primary" disabled={!listInput.success || Boolean(busy)}>{busy === "create" ? "Создаём…" : "Создать список"}</DmButton>
            </form> : null}
          </div>
        </Section>
        {activeList ? <Section title={activeList.name} description="Цена и остаток проверяются при переходе к оформлению.">
          <div className={styles.body}>
          {canWrite ? <div className={styles.form}>
            {cart.error ? <ErrorState description="Не удалось загрузить позиции корзины." action={<DmButton onClick={() => void cart.refresh()}>Обновить</DmButton>} /> : cart.initialLoading ? <LoadingState label="Загружаем позиции корзины…" /> : activeCartItem ? <form className={styles.form} onSubmit={event => { event.preventDefault(); saveItem(); }}>
              <DmField label="Позиция из корзины"><DmSelect value={activeCartItem.id} disabled={Boolean(busy)} onChange={(_, data) => setSelectedCartItemId(data.value)}>
                {cartItems.map(item => <option value={item.id} key={item.id}>{item.offer?.productVariant?.product.canonicalName ?? "Товар"} · {item.offer?.supplier?.organization.displayName ?? "Поставщик"} · {item.quantity}</option>)}
              </DmSelect></DmField>
              <DmButton type="submit" disabled={Boolean(busy) || !parseOrderQuantity(activeCartItem.quantity)}>{busy === "save-item" ? "Сохраняем…" : "Сохранить позицию"}</DmButton>
            </form> : <p>Добавьте товар в корзину, чтобы сохранить его в список.</p>}
          </div> : null}
          {activeList.items.length ? <ul className={styles.items}>{activeList.items.map(item => <li className={styles.item} key={item.id}>
            <div><strong>{item.offer?.productName ?? "Предложение недоступно"}</strong>
              <p>{item.offer?.supplierName ? `${item.offer.supplierName} · ` : ""}{item.quantity} {item.offer?.unit ?? "ед."}{item.offer?.sku ? ` · ${item.offer.sku}` : ""}</p>
              {item.note ? <p>{item.note}</p> : null}
            </div>
            {canWrite ? <div className={styles.actions}>
              <DmButton disabled={Boolean(busy) || !item.offer || !parseOrderQuantity(item.quantity)} onClick={() => purchase(item)}>{busy === `purchase:${item.id}` ? "Проверяем…" : "Проверить и оформить"}</DmButton>
              <DmButton appearance="subtle" disabled={Boolean(busy)} onClick={() => remove(item)} aria-label={`Убрать из списка: ${item.offer?.productName ?? "недоступное предложение"}`}>Убрать</DmButton>
            </div> : null}
          </li>)}</ul> : <p>В списке пока нет товаров</p>}
          </div>
        </Section> : null}
      </div>
    </>}
  </div>;
}
