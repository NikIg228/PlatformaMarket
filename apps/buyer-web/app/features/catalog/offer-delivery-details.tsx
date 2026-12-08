"use client";

import { useEffect, useId, useState } from "react";
import { DrawerBody, DrawerFooter, DrawerHeader, DrawerHeaderTitle, OverlayDrawer, Radio, RadioGroup, useRestoreFocusSource, useRestoreFocusTarget } from "@fluentui/react-components";
import { BuildingShop24Regular } from "@fluentui/react-icons/svg/building-shop";
import { Dismiss24Regular } from "@fluentui/react-icons/svg/dismiss";
import { VehicleTruck24Regular } from "@fluentui/react-icons/svg/vehicle-truck";
import { DmButton } from "@marketplace/ui";
import { guestDeliveryChoice, type CatalogDeliveryMethod } from "../purchasing/catalog-delivery-preference";
import { formatCatalogMoney } from "../../catalog/catalog-view-model";
import type { DeliverySummary } from "../../catalog/offer-delivery-summary";
import type { SupplierOffer } from "./supplier-offers";
import { compareDecimal } from "../product-detail/model";
import styles from "./supplier-offers.module.css";

const labels = { PICKUP: "Самовывоз", SUPPLIER: "Доставка поставщика", CDEK: "СДЭК", YANDEX: "Яндекс Go", JANAPOST: "Jańa Post" };
type Method = CatalogDeliveryMethod;
const brandFiles = { CDEK: "cdek", YANDEX: "yandex-go", JANAPOST: "janapost" };
const demoQuotes = {
  CDEK: { amount: "135000", leadTime: "2–3 дня" },
  YANDEX: { amount: "165000", leadTime: "В течение дня" },
  JANAPOST: { amount: "100000", leadTime: "2–4 дня" },
};
const demoSupplierIds = new Set([
  "c5d2ce73-d2ad-42b3-8fc6-4528f9f5b746",
  "e054a6ac-c556-4d1f-8887-458660982512",
  "73b590a7-9727-4999-85c9-8305da06a6b7",
  "2545bdae-d415-4eb6-82c9-4bbaf23f2f2b",
  "20602a2c-e9ad-466b-8538-17bcb222811f",
]);

function cost(option: DeliverySummary | undefined, total: string | null, currency: string): string | null {
  if (!option || (option.currency && option.currency !== currency)) return null;
  if (option.priceType === "FREE") return "0";
  if (option.priceType === "FREE_FROM_AMOUNT" && total !== null && /^\d+$/.test(option.freeFromAmountMinor ?? "")
    && compareDecimal(total, option.freeFromAmountMinor!) >= 0) return "0";
  if ((option.priceType === "FIXED" || option.priceType === "FREE_FROM_AMOUNT")
    && /^\d+$/.test(option.fixedAmountMinor ?? "")) return option.fixedAmountMinor!;
  return null;
}

function normalize(value: string): Method | null {
  if (value === "PICKUP" || value === "CDEK" || value === "YANDEX" || value === "SUPPLIER") return value;
  if (["SUPPLIER_DELIVERY", "COURIER", "SUPPLIER_CITY", "SELECTED_CITIES", "NATIONWIDE", "PRICE_ON_REQUEST"].includes(value)) return "SUPPLIER";
  return null;
}

export function offerDeliveryOptions(offer: SupplierOffer, total: string | null, demo: boolean) {
  const availability = offer.deliveryAvailability;
  const methods = [...new Set((availability?.methods ?? [...(offer.deliveryMethods ?? []), ...(offer.delivery ?? []).map(row => row.method)])
    .map(normalize).filter((value): value is Method => value !== null))];
  if (availability?.yandexEstimate?.ready && !methods.includes("YANDEX")) methods.push("YANDEX");
  if (demo) {
    for (const method of ["CDEK", "YANDEX", "JANAPOST"] as const) {
      if (!methods.includes(method)) methods.push(method);
    }
  }
  return methods.map(method => {
    if (method === "CDEK" || method === "YANDEX" || method === "JANAPOST") {
      return { method, ...(demo ? demoQuotes[method] : { amount: null, leadTime: null }) };
    }
    const matches = offer.delivery?.filter(row => normalize(row.method) === method) ?? [];
    return { method, amount: cost(matches.length === 1 ? matches[0] : undefined, total, offer.currency), leadTime: null };
  });
}

export function deliveryTotal(total: string | null, delivery: string | null | undefined) {
  const [whole, fraction] = total?.split(".") ?? [];
  return whole !== undefined && delivery != null
    ? `${BigInt(whole) + BigInt(delivery)}${fraction ? `.${fraction}` : ""}`
    : null;
}

function MethodIcon({ method }: { method: Method }) {
  if (method === "PICKUP") return <BuildingShop24Regular aria-hidden="true" />;
  if (method === "SUPPLIER") return <VehicleTruck24Regular aria-hidden="true" />;
  return <img className={styles.carrierLogo} width={24} height={24} alt="" src={`/delivery-brand/${brandFiles[method]}.png`} />;
}

export function isDemoDelivery(offer: SupplierOffer) {
  return process.env.NODE_ENV === "development" && offer.currency === "KZT"
    && demoSupplierIds.has(offer.supplier.organizationId ?? "");
}

export function OfferDeliveryDetails({ offer, quantity, total, city, onSelect, restoreAfterLogin }: {
  offer: SupplierOffer; quantity: string; total: string | null; city?: string;
  onSelect?: (method: Method) => void;
  restoreAfterLogin?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<Method | null>(null);
  const [selected, setSelected] = useState<Method | null>(null);
  const [loginChoice, setLoginChoice] = useState<Method | null>(null);
  useEffect(() => {
    if (restoreAfterLogin) setLoginChoice(guestDeliveryChoice(offer.id));
  }, [restoreAfterLogin, offer.id]);
  const restoreFocusTo = useRestoreFocusTarget();
  const restoreFocusFrom = useRestoreFocusSource();
  const demo = isDemoDelivery(offer);
  const options = offerDeliveryOptions(offer, total, demo);
  if (!options.length) return null;
  const applied = options.find(option => option.method === (selected ?? loginChoice));
  const draft = options.find(option => option.method === pending);
  const preview = deliveryTotal(total, draft?.amount);
  const money = (amount: string) => formatCatalogMoney(amount, offer.currency);
  const optionPrice = (amount: string | null) => amount === null ? "Расчёт при оформлении" : money(amount);
  const openDrawer = () => { setPending(applied?.method ?? null); setOpen(true); };

  return <div className={styles.deliveryDetails}>
    <div className={styles.deliverySelection}>
      {applied ? <span className={styles.deliveryName}>
        <MethodIcon method={applied.method} />
        <span>{labels[applied.method]} · {optionPrice(applied.amount)}{applied.leadTime ? ` · ${applied.leadTime}` : ""}</span>
      </span> : null}
      <DmButton {...restoreFocusTo} appearance={applied ? "subtle" : "outline"} intent={applied ? "default" : "brand"} aria-haspopup="dialog" aria-expanded={open}
        aria-label={applied ? `Изменить доставку — ${offer.supplier.name}` : undefined} onClick={openDrawer}>
        {applied ? "Изменить" : "Рассчитать доставку"}
      </DmButton>
    </div>
    <OverlayDrawer {...restoreFocusFrom} open={open} position="end" size="small" inertTrapFocus
      aria-labelledby={id} backdrop={{ style: { backgroundColor: "color-mix(in srgb, var(--dm-text-primary) 22%, transparent)", backdropFilter: "none" } }}
      onOpenChange={(_, data) => setOpen(data.open)}>
      <DrawerHeader>
        <DrawerHeaderTitle action={<DmButton appearance="subtle" icon={<Dismiss24Regular />}
          aria-label="Закрыть выбор доставки" onClick={() => setOpen(false)} />}>
          <span id={id}>Доставка</span>
        </DrawerHeaderTitle>
        <div>{[offer.supplier.name, city, `${quantity} ед.`].filter(Boolean).join(" · ")}</div>
      </DrawerHeader>
      <DrawerBody>
        {demo ? <p>Тестовые тарифы перевозчиков</p> : null}
        <fieldset className={styles.deliveryChoices}>
          <legend id={`${id}-methods`}>Способы получения</legend>
          <RadioGroup name={id} aria-labelledby={`${id}-methods`} value={draft?.method ?? ""} onChange={(_, { value }) => {
            const option = options.find(({ method }) => method === value);
            if (option) setPending(option.method);
          }}>
            {options.map(({ method, amount, leadTime }) => <Radio key={method} value={method} className={styles.deliveryChoice} label={{
              className: styles.deliveryChoiceLabel,
              children: <>
                <span className={styles.deliveryName}>
                  <MethodIcon method={method} />
                  <span>{labels[method]}{leadTime ? <small className={styles.deliveryLeadTime}>{leadTime}</small> : null}</span>
                </span>
                {amount === null ? <small className={styles.deliveryUnknown}>{optionPrice(amount)}</small> : <span>{money(amount)}</span>}
                {method === "PICKUP" && offer.deliveryAvailability?.pickupAddress ? <small className={styles.deliveryLocation}>{offer.deliveryAvailability.pickupAddress}</small> : null}
              </>,
            }} />)}
          </RadioGroup>
        </fieldset>
      </DrawerBody>
      <DrawerFooter className={styles.deliveryFooter}>
        {preview !== null ? <strong role="status">С доставкой ≈ {money(preview)}</strong> : null}
        <DmButton appearance="primary" fullWidth disabled={!draft} onClick={() => {
          if (!draft) return;
          setSelected(draft.method);
          onSelect?.(draft.method);
          setOpen(false);
        }}>Применить</DmButton>
      </DrawerFooter>
    </OverlayDrawer>
  </div>;
}
