"use client";

import { useEffect, useRef, useState } from "react";
import { Alert24Regular } from "@fluentui/react-icons/svg/alert";
import { ArrowLeft20Regular } from "@fluentui/react-icons/svg/arrow-left";
import { ArrowSync20Regular } from "@fluentui/react-icons/svg/arrow-sync";
import { Box24Regular } from "@fluentui/react-icons/svg/box";
import { Cart24Regular } from "@fluentui/react-icons/svg/cart";
import { CheckmarkCircle24Regular } from "@fluentui/react-icons/svg/checkmark-circle";
import {
  ActionFeedback, DmButton, DmCheckbox, DmDisclosureSummary, DmFeedback, EmptyState, PageHeader,
  Section, VatBreakdown, VatLineAmount, formatMoney, useToast,
} from "@marketplace/ui";
import type { MarketplaceApiClient } from "@marketplace/api-client";
import { cartChangeNotice } from "./cart-notice";
import { cartCommercialChanges } from "./cart-commercial-changes";
import { CartQuantityEditor, CartRemoveAction, useCartCorrection } from "./cart-correction";
import { cartTotalMinor, cartValidationPresentation } from "./cart-view-model";
import { useCartAutoRefresh } from "./use-cart-auto-refresh";
import styles from "./buyer-cart.module.css";
import type { Cart, CartItem, CartValidation, CartValidationItem } from "./types";

type BuyerCartProps = {
  buyerOrganization?: { id: string; name: string };
  hideHeading?: boolean;
  deliveryOnNextStep?: boolean;
  api: MarketplaceApiClient;
  onCartChanged: (cart: Cart) => void;
  onValidated: (value: CartValidation | null) => void;
  cart: Cart | null;
  validation: CartValidation | null;
  validationLoading: boolean;
  busy: string | null;
  onRefresh: () => void;
  onBrowseCatalog: () => void;
  onAcceptChanges: () => void;
  onCheckout: () => void;
};

function CartLine({ item, validation, editor, disabled }: {
  item: CartItem;
  validation?: CartValidationItem;
  editor: ReturnType<typeof useCartCorrection>;
  disabled: boolean;
}) {
  const name = item.offer?.productVariant?.product?.canonicalName ?? "Товар";
  const current = validation?.current;
  const previous = validation?.previous;
  const terms = current ?? previous;
  const priceChanged = validation?.changes.includes("PRICE");
  const stockChanged = validation?.changes.includes("STOCK");
  const unavailable = validation?.status === "UNAVAILABLE" ||
    (current != null && current.fulfillmentStatus !== "AVAILABLE");
  const currency = current?.currency ?? item.currency;
  const available = current ? current.availableQuantity : previous?.availableQuantity;
  const saleUnit = terms?.commercialTerms?.saleUnitName;
  const packaging = terms?.commercialTerms?.packagingName;
  const promotion = current?.promotion;

  return <li className={styles.line} data-state={unavailable ? "unavailable" : validation?.status === "CHANGED" ? "changed" : undefined}>
    <div className={styles.product}>
      <span className={styles.productIcon} aria-hidden="true"><Box24Regular /></span>
      <div className={styles.productInfo}>
        <strong>{name}</strong>
        {saleUnit || packaging ? <small>{[saleUnit, packaging === saleUnit ? null : packaging].filter(Boolean).join(", ")}</small> : null}
        {unavailable && !current
          ? <small className={styles.issue}>Сейчас недоступно</small>
          : available != null ? <small className={stockChanged ? styles.change : undefined}>
            В наличии: {stockChanged && previous?.availableQuantity != null ? <><del>{previous.availableQuantity}</del>{" "}</> : null}{available}
          </small> : null}
        {validation?.message ? <small className={unavailable ? styles.issue : styles.change}>{validation.message}</small> : null}
        {current && validation?.changes.includes("OFFER_RULES") ? cartCommercialChanges(validation.previous, current).map(change =>
          <small key={change} className={styles.change}>{change}</small>
        ) : null}
        {promotion ? <small>Акция «{promotion.name}», {formatMoney(promotion.unitPriceMinor, currency)}
          {promotion.gift ? <><br />Подарок: {promotion.gift.name} × {promotion.gift.quantity}</> : null}
        </small> : null}
      </div>
    </div>
    <div className={styles.quantity}>
      <span className={styles.mobileLabel} aria-hidden="true">Количество</span>
      <CartQuantityEditor id={item.id} name={name} quantity={item.quantity} snapshot={terms} editor={editor} disabled={disabled} />
    </div>
    <div className={styles.unitPrice}>
      <span className={styles.mobileLabel} aria-hidden="true">Цена за ед.</span>
      {priceChanged ? <del><span className="dm-sr-only">Предыдущая цена за единицу: </span>{formatMoney(previous?.unitPriceMinor ?? item.unitPriceMinor, previous?.currency ?? item.currency)}</del> : null}
      <strong><span className="dm-sr-only">Цена за единицу: </span>{formatMoney(current?.unitPriceMinor ?? item.unitPriceMinor, currency)}</strong>
    </div>
    <div className={styles.lineTotal}>
      <span className={styles.mobileLabel} aria-hidden="true">Сумма</span>
      {priceChanged ? <del><span className="dm-sr-only">Предыдущая сумма: </span>{formatMoney(previous?.totalPriceMinor ?? item.totalPriceMinor, previous?.currency ?? item.currency)}</del> : null}
      <strong><span className="dm-sr-only">Сумма позиции: </span>{formatMoney(current?.totalPriceMinor ?? item.totalPriceMinor, currency)}</strong>
      <VatLineAmount tax={terms?.tax} currency={currency} />
    </div>
    <div className={styles.remove}>
      <CartRemoveAction id={item.id} name={name} editor={editor} disabled={disabled} />
    </div>
  </li>;
}

export function BuyerCart({
  buyerOrganization, hideHeading = false, deliveryOnNextStep = false, api, onCartChanged, onValidated,
  cart, validation, validationLoading, busy, onRefresh, onBrowseCatalog, onAcceptChanges, onCheckout,
}: BuyerCartProps) {
  const [confirmedBuyer, setConfirmedBuyer] = useState<string | null>(null);
  const confirmationKey = `${buyerOrganization?.id}:${cart?.id}:${cart?.version}`;
  const buyerConfirmed = Boolean(buyerOrganization?.id && buyerOrganization.id === cart?.buyerOrganizationId && confirmedBuyer === confirmationKey);
  const editor = useCartCorrection({ cart, api, onChanged: onCartChanged, onValidated });
  const notify = useToast();
  const lastChange = useRef<string | null>(null);
  const checkedValidation = validation?.cartId === cart?.id && validation?.cartVersion === cart?.version ? validation : null;
  useEffect(() => {
    if (validationLoading || !checkedValidation) return;
    const notice = cartChangeNotice(checkedValidation);
    if (!notice) { lastChange.current = null; return; }
    if (lastChange.current === notice.key) return;
    lastChange.current = notice.key;
    notify(notice.description, { tone: "warning", title: notice.title });
  }, [checkedValidation, validationLoading, notify]);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!editor.pending && editor.notice === "Позиция удалена из корзины.") {
      const heading = root.current?.querySelector<HTMLElement>("h1") ?? root.current?.ownerDocument.querySelector<HTMLElement>("h1");
      if (heading) { heading.tabIndex = -1; heading.focus(); }
    }
  }, [editor.pending, editor.notice]);

  const checking = validationLoading || editor.pending;
  const locked = Boolean(busy) || checking || cart?.status !== "ACTIVE" || Boolean(cart.checkout);
  useCartAutoRefresh(cart?.id, locked, () => editor.reload(true));
  const validationByItem = new Map((checkedValidation?.items ?? []).map(item => [item.cartItemId, item]));
  const presentation = cartValidationPresentation(checkedValidation, checking);
  const canProceed = buyerConfirmed && !locked && !editor.hasDrafts &&
    checkedValidation?.canCheckout && !checkedValidation.requiresAcceptance;
  const groups = new Map<string, { name: string; items: CartItem[] }>();
  for (const item of cart?.items ?? []) {
    const name = item.offer?.supplier?.organization?.displayName ?? "Поставщик";
    const key = item.offer?.supplierOrganizationId ?? item.offer?.supplier?.organization?.id ?? name;
    const group = groups.get(key);
    if (group) group.items.push(item);
    else groups.set(key, { name, items: [item] });
  }
  const refresh = () => { if (cart) void editor.reload(); else onRefresh(); };

  return <div className={styles.cart} ref={root}>
    {!hideHeading ? <PageHeader title="Корзина клиники" /> : null}
    <div className={styles.navigation}>
      <DmButton appearance="subtle" icon={<ArrowLeft20Regular aria-hidden="true" />} onClick={onBrowseCatalog}>Вернуться в каталог</DmButton>
      {cart?.items.length ? <p>Позиций в корзине: {cart.items.length}</p> : null}
    </div>

    {editor.error ? <ActionFeedback tone="error" description={editor.error} action={<DmButton disabled={Boolean(busy) || checking} onClick={refresh}>Повторить проверку корзины</DmButton>} /> : null}
    {editor.notice ? <ActionFeedback tone="success" description={editor.notice} /> : null}
    {Object.entries(editor.drafts).filter(([id]) => !cart?.items.some(item => item.id === id)).map(([id, draft]) =>
      <DmFeedback key={id} presentation="note" tone="warning" alert title="Позиция удалена из корзины" description={`Несохранённое количество: ${draft.value}.`} action={<DmButton onClick={() => editor.discard(id)}>Отменить ввод удалённой позиции</DmButton>} />
    )}

    {!cart?.items.length ? <Section>
      <EmptyState icon={<Cart24Regular />} title="Корзина пока пуста"
        description="Добавьте товары из каталога, чтобы собрать заказ."
        action={<DmButton appearance="primary" onClick={onBrowseCatalog}>Перейти в каталог</DmButton>} />
    </Section> : <>
      <div className={styles.validation}>
        <div className={styles.validationText} role={presentation.tone === "danger" || presentation.blocking && presentation.tone === "warning" ? "alert" : "status"} data-tone={presentation.tone}>
          {presentation.tone === "success" ? <CheckmarkCircle24Regular aria-hidden="true" />
            : presentation.tone === "neutral" ? <ArrowSync20Regular aria-hidden="true" /> : <Alert24Regular aria-hidden="true" />}
          <span>{presentation.message}</span>
        </div>
        <DmButton appearance="subtle" size="small" disabled={locked} onClick={refresh}>Проверить корзину</DmButton>
      </div>

      <div className={styles.layout}>
        <div className={styles.supplierList}>
          {Array.from(groups, ([key, group]) => <section key={key} className={styles.panel} aria-label={group.name}>
            <h2 className={styles.supplierName}>{group.name}</h2>
            <div className={styles.columns} aria-hidden="true">
              <span>Товар</span><span>Количество</span><span>Цена за ед.</span><span>Сумма</span>
            </div>
            <ul className={styles.items}>
              {group.items.map(item => <CartLine key={item.id} item={item} validation={validationByItem.get(item.id)} editor={editor} disabled={locked} />)}
            </ul>
          </section>)}
        </div>

        <section className={`${styles.panel} ${styles.summary}`} aria-labelledby="cart-summary-title">
          <h2 id="cart-summary-title">Итого</h2>
          <dl className={styles.summaryValues}>
            <div className={styles.summaryRow}><dt>Товары</dt><dd className={styles.total}>{formatMoney(cartTotalMinor(cart, checkedValidation), cart.currency)}</dd></div>
            {deliveryOnNextStep ? <div className={styles.summaryRow}><dt>Доставка</dt><dd>На следующем шаге</dd></div> : null}
          </dl>
          <small className={styles.summaryNote}>Финальная сумма фиксируется после резерва.</small>
          <details className={styles.taxSummary}>
            <DmDisclosureSummary>Расчёт НДС</DmDisclosureSummary>
            <VatBreakdown lines={cart.items.map(item => {
              const checked = validationByItem.get(item.id);
              return (checked?.current ?? checked?.previous)?.tax;
            })} currency={cart.currency} />
          </details>

          <DmCheckbox checked={buyerConfirmed} disabled={locked || !buyerOrganization}
            label={`Подтверждаю покупку от организации: ${buyerOrganization?.name ?? "организация не подтверждена"}`}
            onChange={event => setConfirmedBuyer(event.target.checked ? confirmationKey : null)} />
          {editor.hasDrafts ? <p className={styles.summaryNote} role="status">Сохраните или отмените введённое количество перед оформлением.</p> : null}
          {checkedValidation?.hasChanges ? <DmButton
            appearance={checkedValidation.requiresAcceptance ? "primary" : "secondary"}
            icon={<ArrowSync20Regular aria-hidden="true" />}
            onClick={onAcceptChanges} disabled={locked || editor.hasDrafts}>
            {busy === "reprice" ? "Применяем изменения" : "Принять изменения"}
          </DmButton> : null}
          <DmButton appearance="primary" size="large" fullWidth disabled={!canProceed}
            onClick={() => { if (canProceed) onCheckout(); }}>
            {busy === "checkout" ? "Переходим к оформлению…" : "Оформить заказ"}
          </DmButton>
        </section>
      </div>
    </>}
  </div>;
}
