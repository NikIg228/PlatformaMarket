"use client";

import { useEffect, useRef, useState } from "react";
import { Popover, PopoverSurface, PopoverTrigger, Tooltip } from "@fluentui/react-components";
import { DmButton, DmField, DmInput } from "@marketplace/ui";
import { Add20Regular } from "@fluentui/react-icons/svg/add";
import { Delete20Regular } from "@fluentui/react-icons/svg/delete";
import { Subtract20Regular } from "@fluentui/react-icons/svg/subtract";
import { MarketplaceApiError, type MarketplaceApiClient } from "@marketplace/api-client";
import { parseCartQuantity } from "./cart-correction-model";
import styles from "./buyer-cart.module.css";
import type { Cart, CartLineSnapshot, CartValidation } from "./types";

type Draft = { value: string; version: number };
type Props = {
  cart: Cart | null;
  api: MarketplaceApiClient;
  onChanged: (cart: Cart) => void;
  onValidated: (value: CartValidation | null) => void;
};

export function useCartCorrection({ cart, api, onChanged, onValidated }: Props) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const inFlight = useRef(false);
  useEffect(() => {
    // A concurrent checkout can remove the active cart. Retain the local draft
    // until the user explicitly discards it; a new cart starts a fresh editor.
    if (!cart?.id) return;
    setDrafts({}); setError(null); setNotice(null); setRemoving(null);
  }, [cart?.id]);

  const failure = (cause: unknown) => {
    if (cause instanceof MarketplaceApiError && cause.status === 409) return "Корзина изменилась или уже оформляется. Ваш ввод сохранён. Повторите проверку корзины, сравните сохранённое количество и повторите действие.";
    if (cause instanceof MarketplaceApiError && (cause.status === 401 || cause.status === 403)) return "Нет доступа к изменению корзины. Ваш ввод сохранён; проверьте вход и права сотрудника.";
    return "Сервер не подтвердил изменение. Ваш ввод сохранён. Повторите проверку корзины, чтобы узнать результат, затем повторите действие при необходимости.";
  };
  async function validate(next: Cart) {
    onValidated(null);
    if (next.status !== "ACTIVE" || next.checkout || !next.items.length) return;
    try { onValidated(await api.validateCart(next.id)); }
    catch { setError("Корзина сохранена, но цены и остатки не проверены. Повторите проверку корзины перед оформлением."); }
  }
  function discard(id: string) { setDrafts(previous => { const next = { ...previous }; delete next[id]; return next; }); }
  function edit(id: string, value: string) {
    if (!cart || inFlight.current) return;
    setDrafts(previous => ({ ...previous, [id]: { value, version: previous[id]?.version ?? cart.version } }));
    setNotice(null);
  }
  async function reload(background = false) {
    if (!cart || inFlight.current) return;
    inFlight.current = true; setPending(true);
    if (!background) { setError(null); setNotice(null); }
    onValidated(null);
    try {
      const next = await api.workspaceCart(cart.id);
      if (!next) throw new Error("Cart missing");
      onChanged(next);
      setDrafts(previous => Object.fromEntries(Object.entries(previous).map(([id, draft]) => [id, { ...draft, version: next.version }])));
      if (!background && (next.checkout || next.status !== "ACTIVE")) {
        setNotice("Корзина уже оформляется или оформлена. Проверьте раздел «Заказы». Несохранённый ввод не меняет заказ и остаётся только на этом экране.");
      }
      await validate(next);
    } catch (cause) { setError(current => background && current ? current : failure(cause)); }
    finally { inFlight.current = false; setPending(false); }
  }
  async function save(id: string, remove = false) {
    if (!cart || inFlight.current) return;
    const draft = drafts[id];
    const quantity = draft ? parseCartQuantity(draft.value) : null;
    if (!remove && quantity === null) { setError("Введите количество больше нуля, не более 100 и до 6 знаков после запятой. Для удаления используйте отдельную кнопку."); return; }
    inFlight.current = true; setPending(true); setError(null); setNotice(null); onValidated(null);
    try {
      const next = remove
        ? await api.removeCartItem(cart.id, id, { expectedVersion: cart.version })
        : await api.updateCartItem(cart.id, id, { expectedVersion: draft.version, quantity: quantity! });
      onChanged(next);
      setDrafts(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id).map(([key, value]) => [key, { ...value, version: next.version }])));
      setRemoving(null); setNotice(remove ? "Позиция удалена из корзины." : "Количество сохранено. Новые цены не принимаются автоматически.");
      await validate(next);
    } catch (cause) { setError(failure(cause)); }
    finally { inFlight.current = false; setPending(false); }
  }
  return { drafts, pending, error, notice, removing, setRemoving, edit, discard, reload, save, hasDrafts: Object.keys(drafts).length > 0 };
}

export function CartQuantityEditor({ id, name, quantity, snapshot, editor, disabled }: {
  id: string; name: string; quantity: string; snapshot?: CartLineSnapshot;
  editor: ReturnType<typeof useCartCorrection>; disabled: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const draft = editor.drafts[id];
  const hadDraft = useRef(Boolean(draft));
  useEffect(() => {
    if (draft) hadDraft.current = true;
    else if (hadDraft.current && !editor.pending) {
      root.current?.querySelector('input')?.focus();
      hadDraft.current = false;
    }
  }, [draft, editor.pending]);
  const value = draft?.value ?? quantity;
  const parsed = parseCartQuantity(value);
  const invalid = draft !== undefined && parsed === null;
  const step = Number(snapshot?.orderIncrement);
  const minimum = Number(snapshot?.minimumOrderQuantity);
  // Match the contract's six decimal places and keep the result as a local draft.
  const shifted = (direction: 1 | -1) => {
    if (parsed === null || !Number.isFinite(step) || step <= 0) return null;
    const next = Number((parsed + step * direction).toFixed(6));
    return next >= minimum && parseCartQuantity(String(next)) !== null ? String(next) : null;
  };
  const fewer = shifted(-1), more = shifted(1);
  return <div className={styles.quantityEditor} ref={root}>
    <div className={styles.stepper} data-stepped={Boolean(snapshot)}>
      {snapshot ? <DmButton size="small" appearance="subtle" icon={<Subtract20Regular />} aria-label={`Уменьшить количество: ${name}`} disabled={disabled || !fewer} onClick={() => { if (fewer) editor.edit(id, fewer); }} /> : null}
      <DmField className={styles.quantityField} validationMessage={invalid ? "Число больше 0, до 100; не более 6 знаков после запятой." : undefined} validationState={invalid ? "error" : "none"}>
        <DmInput className={styles.quantityInput} size="small" aria-label={`Количество: ${name}`} inputMode="decimal" maxLength={10} value={value} disabled={disabled} onChange={(_, data) => editor.edit(id, data.value)} />
      </DmField>
      {snapshot ? <DmButton size="small" appearance="subtle" icon={<Add20Regular />} aria-label={`Увеличить количество: ${name}`} disabled={disabled || !more} onClick={() => { if (more) editor.edit(id, more); }} /> : null}
      <Popover><PopoverTrigger disableButtonEnhancement><Tooltip content="Количество в единицах продажи" relationship="description"><DmButton size="small" appearance="subtle" aria-label={`Помощь: количество ${name}`}>?</DmButton></Tooltip></PopoverTrigger><PopoverSurface>
        <p>Сколько единиц продажи вы хотите заказать. Изменение применяется только по кнопке «Сохранить количество».</p>
        {snapshot ? <p>Минимум: {snapshot.minimumOrderQuantity}. Шаг заказа: {snapshot.orderIncrement}.</p> : <p>Минимум и кратность проверяются по условиям поставщика.</p>}
      </PopoverSurface></Popover>
    </div>
    {draft ? <>
      <small>Сохранено: {quantity}</small>
      <div className={styles.rowActions}>
        <DmButton size="small" disabled={disabled || invalid} onClick={() => void editor.save(id)}>Сохранить количество</DmButton>
        <DmButton size="small" appearance="subtle" disabled={disabled} onClick={() => editor.discard(id)}>Отменить ввод</DmButton>
      </div>
    </> : null}
  </div>;
}

export function CartRemoveAction({ id, name, editor, disabled }: {
  id: string; name: string; editor: ReturnType<typeof useCartCorrection>; disabled: boolean;
}) {
  const removeButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const open = editor.removing === id;
  useEffect(() => { if (open) keepButton.current?.focus(); }, [open]);
  return <Popover open={open} onOpenChange={(_, data) => editor.setRemoving(data.open ? id : null)}>
    <PopoverTrigger disableButtonEnhancement>
      <DmButton ref={removeButton} appearance="subtle" icon={<Delete20Regular />} aria-label="Удалить позицию" title={`Удалить: ${name}`} disabled={disabled} />
    </PopoverTrigger>
    <PopoverSurface aria-label={`Подтверждение удаления: ${name}`}>
      <p>Удалить «{name}» из корзины?</p>
      <div className={styles.rowActions}>
        <DmButton size="small" intent="danger" disabled={disabled} onClick={() => void editor.save(id, true)}>Да, удалить</DmButton>
        <DmButton ref={keepButton} size="small" disabled={disabled} onClick={() => { editor.setRemoving(null); removeButton.current?.focus(); }}>Оставить</DmButton>
      </div>
    </PopoverSurface>
  </Popover>;
}
