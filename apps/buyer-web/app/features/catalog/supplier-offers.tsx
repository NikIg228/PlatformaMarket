"use client";
import { LoadingState } from "@marketplace/ui/loading-state";
import { DmInput } from "@marketplace/ui/controls";
import type { OfferDeliveryAvailability, OrganizationContact } from "@marketplace/schemas";
import { useEffect, useRef, useState } from "react";
import { MarketplaceApiClient, workspacePath } from "@marketplace/api-client";
import { ActionFeedback, DmDropdown, DmField, DmButton, StatusTag, actionFailure } from "@marketplace/ui";
import { sessionApiContext, useVerifiedSession } from "../../workspace-session";
import { formatCatalogMoney } from "../../catalog/catalog-view-model";
import { OfferDeliverySummary, type DeliverySummary } from "../../catalog/offer-delivery-summary";
import { deliveryLabel } from "../../catalog-ranking";
import styles from "./supplier-offers.module.css";
import { saleTotal } from "../product-detail/model";
import { Add24Regular } from "@fluentui/react-icons/svg/add";
import { Subtract24Regular } from "@fluentui/react-icons/svg/subtract";
import { QuestionCircle24Regular } from "@fluentui/react-icons/svg/question-circle";
import { SupplierQuestion } from "./supplier-question";
import { SupplierIdentity } from "./supplier-identity";
import { deliveryTotal, isDemoDelivery, offerDeliveryOptions, OfferDeliveryDetails } from "./offer-delivery-details";
import { guestDeliveryChoice, rememberCatalogDelivery, type CatalogDeliveryMethod } from "../purchasing/catalog-delivery-preference";
import { quantityRules, initialQuantity, validQuantity, clampQuantityInput, MAX_SUPPLIER_QUANTITY } from "./supplier-quantity";
import { personalCartPath } from "@marketplace/schemas/product-navigation";
import { personalCartBrowserApi, personalCartCsrf, usePersonalCartAccount } from "../personal-cart/personal-account";

export type SupplierOffer = {
  id: string; supplier: { id?: string; organizationId?: string; name: string; logoUrl?: string | null; publicContact?: OrganizationContact | null }; priceMinor: string | null;
  normalizedPriceMinor?: string | null; currency: string;
  packaging?: { name: string; quantityInBaseUnit?: string; unit?: string | null };
  warehouseCity?: string;
  deliveryAvailability?:OfferDeliveryAvailability;
  available: boolean; deliveryMethods?: string[]; delivery?: DeliverySummary[];
  verifiedDocuments?: boolean; officialDistributor?: boolean;
  minimumOrderQuantity?: string; orderIncrement?: string;
};

export function SupplierOffers({ offers, loginHref, compact = false, productName, comparison = false, imageUrl, deliveryCity }: {
  offers: SupplierOffer[]; loginHref: string; compact?: boolean; productName?: string; comparison?: boolean; imageUrl?: string;
  deliveryCity?: string;
}) {
  const { session, ready } = useVerifiedSession();
  const [preferred,setPreferred]=useState('');
  useEffect(()=>{try{setPreferred(localStorage.getItem('market:delivery-preference')??'');}catch{}},[]);
  const visibleOffers=comparison ? offers : offers.filter(offer=>!preferred||(preferred==='YANDEX'?offer.deliveryAvailability?.yandexEstimate?.ready:offer.deliveryAvailability?.methods.includes(preferred as 'CDEK')));
  const signedIn = Boolean(session?.organizationId);
  const personal = usePersonalCartAccount(ready && !signedIn);
  const personalAccount = personal.account;
  const identityKey = `${session?.sessionId ?? personalAccount?.sessionId ?? "guest"}:${session?.organizationId ?? ""}`;
  const identity = useRef(identityKey);
  identity.current = identityKey;
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [deliveryChoices, setDeliveryChoices] = useState<Record<string, CatalogDeliveryMethod>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const lock = useRef(false);
  const purchaseKeys = useRef<Record<string,string>>({});
  const [question, setQuestion] = useState<SupplierOffer | null>(null);
  const questionTrigger = useRef<HTMLElement | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "success" | "error" | "warning"; title: string; description: string; purchase?: boolean } | null>(null);
  useEffect(() => { setFeedback(null); setQuantities({}); setDeliveryChoices({}); setBusy(null); lock.current = false; }, [identityKey]);
  const add = async (offer: SupplierOffer, purchase = false) => {
    const raw = quantities[offer.id] ?? initialQuantity(offer);
    const quantity = Number(raw);
    if (lock.current || !ready || !offer.available || offer.priceMinor == null || !validQuantity(raw, offer)) return;
    if (!signedIn && !personalAccount) {
      if (comparison) guestDeliveryChoice(offer.id, deliveryChoices[offer.id] ?? null);
      window.location.assign(loginHref);
      return;
    }
    if (!navigator.onLine) { setFeedback({ tone: "warning", title: "Нет подключения к сети", description: "Не удалось проверить актуальные цены и наличие." }); return; }
    lock.current = true;
    setBusy(offer.id);
    setFeedback(null);
    let writing = false;
    const started = identity.current;
    try {
      if (personalAccount) {
        const api = personalCartBrowserApi;
        const csrf = personalCartCsrf();
        const current = await api.current();
        if (identity.current !== started) return;
        if (current && current.ownerUserId !== personalAccount.id) {
          personal.refresh();
          return;
        }
        writing = true;
        const cart = current ?? await api.create(personalAccount.id, csrf);
        if (identity.current !== started) return;
        await api.add(cart.id, { expectedAccountId: personalAccount.id, expectedVersion: cart.version, offerId: offer.id, quantity }, csrf);
      } else if (session?.organizationId) {
      const api = new MarketplaceApiClient(process.env.NEXT_PUBLIC_API_URL ?? "/api", sessionApiContext);
      if (purchase) {
        const key = `purchase-request:${identityKey}:${offer.id}:${quantity}`;
        let requestId: string | undefined = purchaseKeys.current[key];
        if (!requestId) {
          try { requestId = sessionStorage.getItem(key) ?? undefined; } catch { /* Session storage is optional. */ }
          requestId ??= crypto.randomUUID();
          purchaseKeys.current[key] = requestId;
          try { sessionStorage.setItem(key, requestId); } catch { /* Keep the same key in memory for retries. */ }
        }
        writing = true;
        const draft = await api.createPurchaseDraft(session.organizationId, {requestId, offerId:offer.id, quantity});
        if (identity.current !== started) return;
        delete purchaseKeys.current[key];
        try { sessionStorage.removeItem(key); } catch { /* A known result is already available. */ }
        window.location.assign(`/clinic/purchase/${draft.id}`);
        return;
      }
      const carts = await api.listCarts(session.organizationId);
      if (identity.current !== started) return;
      let cart = carts.find(item => item.status === "ACTIVE" && item.currency === offer.currency);
      if (!cart) { writing = true; cart = await api.createCart(session.organizationId, { currency: offer.currency }); writing = false; }
      if (identity.current !== started) return;
      writing = true;
      const item = await api.addCartItem(cart.id, { offerId: offer.id, quantity });
      if (identity.current === started && comparison) {
        const demo = isDemoDelivery(offer);
        const method = deliveryChoices[offer.id] ?? guestDeliveryChoice(offer.id);
        const option = offerDeliveryOptions(offer, item.totalPriceMinor, demo).find(row => row.method === method);
        rememberCatalogDelivery(session.organizationId, item, option ? {
          method: option.method, amount: option.amount, demo: demo && ["CDEK", "YANDEX", "JANAPOST"].includes(option.method),
        } : null);
        guestDeliveryChoice(offer.id, null);
      }
      }
      if (identity.current !== started) return;
      setFeedback({ tone: "success", title: "Добавлено в корзину", description: `${productName ?? offer.supplier.name} · ${quantity} ед. продажи${offer.packaging?.name ? ` (${offer.packaging.name})` : ""}.` });
    } catch (cause) {
      if (identity.current !== started) return;
      const failure = actionFailure(cause, { write: writing, title: purchase ? "Не удалось открыть заказ" : "Не удалось добавить товар" });
      setFeedback({ ...failure, purchase, ...(failure.title === "Результат пока неизвестен" ? { description: purchase ? "Повторите покупку: откроется тот же черновик без повторной отправки поставщику." : "Проверьте корзину перед повторным добавлением." } : {}) });
    }
    finally { if (identity.current === started) { lock.current = false; setBusy(null); } }
  };
  return <div className={`${styles.list} ${compact ? styles.compact : ""} ${comparison ? styles.comparison : ""}`}>
    <SupplierQuestion key={session?.organizationId ?? "guest"} offer={question} productName={productName} imageUrl={imageUrl} onClose={() => setQuestion(null)} onClosed={() => questionTrigger.current?.focus({ preventScroll: true })} />
    {!comparison || offers.length ? <p className={styles.hint}>Цена указана за единицу продажи.</p> : null}
    {feedback ? <ActionFeedback {...feedback} action={feedback.tone === "success" || (feedback.title === "Результат пока неизвестен" && !feedback.purchase) ? <DmButton as="a" href={personalAccount ? personalCartPath : workspacePath("BUYER", "/cart")}>Перейти в корзину</DmButton> : undefined} /> : null}
    {!comparison&&offers.length>0&&<DmField label="Способ получения"><DmDropdown value={preferred} onChange={(_,data)=>{setPreferred(data.value);try{localStorage.setItem('market:delivery-preference',data.value);}catch{}}}><option value="">Все способы</option><option value="CDEK">СДЭК</option><option value="YANDEX">Яндекс Доставка · расчёт</option><option value="SUPPLIER">Доставка поставщика</option><option value="PICKUP">Самовывоз</option></DmDropdown></DmField>}
    {!comparison&&preferred&&!visibleOffers.length&&<p role="status">Нет предложений с выбранным способом получения. Измените фильтр.</p>}
    {!offers.length ? comparison ? null : <p>Предложения пока отсутствуют.</p> : visibleOffers.map(original => {
      const offer={...original,available:original.available&&(!original.deliveryAvailability||original.deliveryAvailability.methods.length>0)};
      const { min, step } = quantityRules(offer);
      const quantity = quantities[offer.id] ?? initialQuantity(offer);
      const valid = validQuantity(quantity, offer);
      const changeQuantity = (direction: number) => setQuantities(current => ({ ...current, [offer.id]: String(Number((Math.max(Number(initialQuantity(offer)), (Number(quantity) || Number(initialQuantity(offer))) + direction * step)).toFixed(6))) }));
      const total = valid && offer.priceMinor != null ? saleTotal(offer.priceMinor, quantity) : null;
      const method = deliveryChoices[offer.id] ?? (signedIn ? guestDeliveryChoice(offer.id) : null);
      const estimate = comparison && method ? offerDeliveryOptions(offer, total, isDemoDelivery(offer)).find(option => option.method === method) : null;
      const withDelivery = deliveryTotal(total, estimate?.amount);
      return <article className={styles.row} key={offer.id} aria-label={`Предложение: ${offer.supplier.name}`}>
        <div className={styles.supplier}>
          <SupplierIdentity supplier={offer.supplier} />
          {!comparison && offer.supplier.publicContact ? <div className={styles.contact} aria-label="Официальный контакт поставщика">
            <span>{offer.supplier.publicContact.contactName}</span>
            <a href={`tel:${offer.supplier.publicContact.phone.replace(/[^+\d]/g, "")}`}>{offer.supplier.publicContact.phone}</a>
            <a href={`mailto:${offer.supplier.publicContact.email}`}>{offer.supplier.publicContact.email}</a>
          </div> : null}
          {comparison && offer.warehouseCity ? <small>{offer.warehouseCity}</small> : null}
          {!comparison ? <StatusTag tone={offer.available ? "success" : "warning"}>{offer.available ? "В наличии" : "Под заказ"}</StatusTag> : null}
          {offer.verifiedDocuments ? <small>Документы проверены</small> : null}
          {offer.officialDistributor ? <small>Официальный дистрибьютор</small> : null}
        </div>
        <div className={styles.conditions}>
          {comparison ? <StatusTag tone={offer.available ? "success" : "warning"}>{offer.available ? "В наличии" : "Нет актуального наличия"}</StatusTag> : <><small className={styles.label}>Фасовка</small>
          <span>{offer.packaging?.name || "Уточняется"}{offer.packaging?.quantityInBaseUnit && offer.packaging.unit ? ` · ${offer.packaging.quantityInBaseUnit} ${offer.packaging.unit}` : ""}</span></>}
          {min !== 1 || step !== 1 ? <small>Минимум {min} · кратность {step}</small> : null}
          {!comparison ? <small className={styles.label}>Доставка</small> : null}
          {offer.deliveryAvailability ? <><span>{offer.deliveryAvailability.methods.map(x=>({CDEK:'СДЭК',PICKUP:'Самовывоз',SUPPLIER:'Доставка поставщика'})[x]).join(' · ')||'Нет доступных способов получения'}</span>{offer.deliveryAvailability.methods.includes('CDEK')&&<small>Тариф и доступность адреса проверяются при оформлении.</small>}</> : offer.delivery ? <OfferDeliverySummary options={offer.delivery} currency={offer.currency} /> : <span>{deliveryLabel(offer.deliveryMethods ?? [])}</span>}
          {!comparison && offer.deliveryAvailability?.yandexEstimate?.ready && <small>Яндекс Доставка: доступен предварительный расчёт. Оформление пока недоступно.</small>}
          {comparison ? <OfferDeliveryDetails key={identityKey} offer={offer} quantity={quantity} total={total} city={deliveryCity} restoreAfterLogin={signedIn}
            onSelect={method => setDeliveryChoices(current => ({ ...current, [offer.id]: method }))} /> : null}
        </div>
        <div className={styles.price}>
          <strong>{formatCatalogMoney(offer.priceMinor, offer.currency)}</strong>
          {!comparison ? <small>за единицу продажи</small> : null}
          {!comparison && offer.normalizedPriceMinor && offer.packaging?.unit && !(offer.packaging.quantityInBaseUnit === "1" && offer.normalizedPriceMinor === offer.priceMinor) ? <small>{formatCatalogMoney(offer.normalizedPriceMinor, offer.currency)} / {offer.packaging.unit}</small> : null}
          {withDelivery !== null ? <small className={styles.deliveryTotal} role="status">С доставкой ≈ {formatCatalogMoney(withDelivery, offer.currency)}</small> : null}
        </div>
        <div className={styles.action}>
          {session?.organizationId && !comparison ? <DmButton onClick={event => { questionTrigger.current = event.currentTarget; setQuestion(offer); }}>Задать вопрос поставщику</DmButton> : null}
          <div className={styles.quantityRow}>
          {comparison ? <DmButton icon={<Subtract24Regular />} aria-label={`Уменьшить количество у ${offer.supplier.name}`} disabled={busy !== null || !offer.available || !valid || Number(quantity) <= Number(initialQuantity(offer))} onClick={() => changeQuantity(-1)} /> : null}
          <label>{comparison ? null : "Количество"}<DmInput quantity={comparison} className={comparison ? undefined : styles.quantity} type="number" min={min} step={step} max={MAX_SUPPLIER_QUANTITY} value={quantity} disabled={busy !== null || !offer.available}
            aria-label={`Количество у ${offer.supplier.name}`} aria-invalid={!valid}
            onChange={e => {
              const value = clampQuantityInput(e.target.value);
              e.target.value = value;
              setQuantities(current => ({ ...current, [offer.id]: value }));
            }} /></label>
          {comparison ? <DmButton icon={<Add24Regular />} aria-label={`Увеличить количество у ${offer.supplier.name}`} disabled={busy !== null || !offer.available || !valid || Number(quantity) + step > MAX_SUPPLIER_QUANTITY} onClick={() => changeQuantity(1)} /> : null}
          </div>
          {!valid ? <small className={styles.quantityNote} role="alert">{min > MAX_SUPPLIER_QUANTITY ? "Минимум поставщика превышает лимит 100 единиц продажи." : `Укажите от ${min} до ${MAX_SUPPLIER_QUANTITY} единиц продажи с шагом ${step} от минимума.`}</small> : null}
          {comparison && total && quantity !== "1" ? <small className={styles.quantityNote}>Товары: {formatCatalogMoney(total, offer.currency)}</small> : null}
          <DmButton className={comparison ? styles.buy : undefined} appearance="primary" disabled={!ready || !personal.ready || busy !== null || !valid || !offer.available || offer.priceMinor == null} onClick={() => void add(offer, !comparison && !personalAccount)}>
            {!ready || !personal.ready || busy === offer.id ? <LoadingState presentation="inline" label={comparison || personalAccount ? "Готовим корзину…" : "Готовим покупку…"} /> : !offer.available ? comparison ? "Недоступно" : "Под заказ" : offer.priceMinor == null ? "Нет цены" : comparison || personalAccount ? "В корзину" : signedIn ? "Купить" : "Войти и купить"}
          </DmButton>
          {signedIn && !comparison ? <DmButton disabled={!ready || busy !== null || !valid || !offer.available || offer.priceMinor == null} onClick={() => void add(offer)}>В корзину</DmButton> : null}
          {session?.organizationId && comparison ? <DmButton appearance="outline" icon={<QuestionCircle24Regular />} aria-label="Задать вопрос" title="Задать вопрос поставщику" className={styles.question}
            onClick={event => { questionTrigger.current = event.currentTarget; setQuestion(offer); }} /> : null}
        </div>
      </article>;
    })}
  </div>;
}
