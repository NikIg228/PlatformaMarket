"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Tab } from "@fluentui/react-components";
import { MarketplaceApiClient, frontendFeatures } from "@marketplace/api-client";
import { DmButton, DmSelect, DmSurface, DmTabList, EmptyState, ErrorState, LoadingState } from "@marketplace/ui";
import { VehicleTruck24Regular } from "@fluentui/react-icons/svg/vehicle-truck";
import { MarketplaceHeader } from "../marketplace-header/marketplace-header";
import { useDeliveryContext } from "../marketplace-header/delivery-context";
import { SupplierOffers } from "../catalog/supplier-offers";
import { PromotionsStorefront } from "../catalog/promotions-storefront";
import { formatCatalogMoney } from "../../catalog/catalog-view-model";
import { productLoginUrl } from "../../public-links";
import { isStorefrontPath, safeCatalogReturn } from "../../catalog/marketplace-url";
import { compactProductTitle } from "../../catalog/product-title";
import { ProductGallery } from "./product-gallery";
import { compareDecimal, offerAvailable, packageKey, packageLabel, productAttributes, selectedOffers, selectionFromQuery, toSupplierOffer, type Comparison } from "./model";
import styles from "./product-detail.module.css";

export type ProductDetailProps = {
  initial: Comparison; returnTo: string; description: string | null;
  sourceUrl: string | null; image: { src: string; alt: string } | null;
  initialVariant?: string; initialPackage?: string;
  displayName?: string;
  documents?: Array<{ name: string; description: string; format: string; href: string }>;
};

export function ProductDetail({ initial, returnTo, description, sourceUrl, image, initialVariant = "", initialPackage = "", displayName, documents = [] }: ProductDetailProps) {
  const delivery = useDeliveryContext();
  const [comparison, setComparison] = useState(initial);
  const [variantId, setVariantId] = useState(initialVariant);
  const [packaging, setPackaging] = useState(initialPackage);
  const [sort, setSort] = useState("cheapest");
  const [tab, setTab] = useState("offers");
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [revision, setRevision] = useState(0);
  const [loadedCity, setLoadedCity] = useState<string | null>(null);
  const title = compactProductTitle(comparison.product.name, displayName);
  useEffect(() => {
    const restore = () => { const selection = selectionFromQuery(initial, new URLSearchParams(window.location.search)); setVariantId(selection.variant); setPackaging(selection.packaging); };
    if (window.location.hash === "#product-information") setTab("attributes");
    restore(); window.addEventListener("popstate", restore);
    const restoreTab = () => {
      if (window.location.hash === "#product-information") setTab("attributes");
      if (window.location.hash === "#supplier-offers") setTab("offers");
    };
    window.addEventListener("hashchange", restoreTab);
    return () => { window.removeEventListener("popstate", restore); window.removeEventListener("hashchange", restoreTab); };
  }, [initial]);
  useEffect(() => {
    if (!delivery.ready) return;
    let active = true;
    setStatus("loading");
    const city = delivery.city?.id ?? "";
    const api = new MarketplaceApiClient(process.env.NEXT_PUBLIC_API_URL ?? "/api", {});
    api.comparePublicOffers(initial.product.id, { quantity: 1, ...(city ? { cityId: city } : {}) })
      .then(result => { if (active) { setComparison(result); setLoadedCity(city); setStatus("ready"); } })
      .catch(() => { if (active) setStatus("error"); });
    return () => { active = false; };
  }, [initial.product.id, delivery.ready, delivery.city?.id, revision]);
  const variant = comparison.variants.find(item => item.id === variantId) ?? comparison.variants.find(item => item.id === comparison.selectedVariantId) ?? comparison.variants[0];
  const variantOffers = comparison.offers.filter(offer => offer.variantId === variant?.id);
  const packages = Array.from(new Map(variantOffers.map(offer => [packageKey(offer), offer])).entries());
  const selectedPackage = packages.some(([key]) => key === packaging) ? packaging : packages[0]?.[0] ?? "";
  const offers = selectedOffers(comparison, variant?.id ?? "", selectedPackage, sort);
  const supplierOffers = offers.map(offer => {
    const warehouse = offer.availability.find(item => item.warehouseId === offer.deliveryAvailability?.warehouseId);
    return { ...toSupplierOffer(offer), warehouseCity: delivery.cities.find(city => city.id === warehouse?.cityId)?.nameRu };
  });
  const cheapestAvailable = offers.filter(offerAvailable).sort((a, b) => compareDecimal(a.price.amountMinor, b.price.amountMinor))[0];
  const displayedOffer = cheapestAvailable ?? [...offers].sort((a, b) => compareDecimal(a.price.amountMinor, b.price.amountMinor))[0];
  const attributes = productAttributes(comparison, variant?.id ?? "");
  const fresh = status === "ready" && delivery.ready && loadedCity === (delivery.city?.id ?? "");
  const choose = (nextVariant: string, nextPackage: string) => {
    setVariantId(nextVariant); setPackaging(nextPackage);
    const url = new URL(window.location.href);
    url.searchParams.delete("offer");
    url.searchParams.set("variant", nextVariant);
    if (nextPackage) url.searchParams.set("packaging", nextPackage); else url.searchParams.delete("packaging");
    window.history.pushState(window.history.state, "", url.pathname + url.search);
  };
  const currentReturn = typeof window === "undefined" ? returnTo : safeCatalogReturn(new URLSearchParams(window.location.search).get("returnTo") ?? returnTo);
  const loginHref = productLoginUrl(`/products/${encodeURIComponent(initial.product.id)}?${new URLSearchParams({ returnTo: currentReturn, variant: variant?.id ?? "", packaging: selectedPackage })}`);
  const facts: Array<[string, string]> = [
    ...(comparison.product.manufacturer ? [["Производитель", comparison.product.manufacturer] as [string, string]] : []),
    ...(variant?.sku ? [["Артикул", variant.sku] as [string, string]] : []),
    ...attributes,
  ];
  return <div className={styles.page}>
    <MarketplaceHeader />
    <main className={styles.shell}>
      <nav className={styles.backNav} aria-label="Навигация по каталогу"><Link className={styles.back} href={currentReturn}>{isStorefrontPath(currentReturn.split("?")[0] ?? "") ? "← Витрина поставщика" : "← Каталог"}</Link></nav>
      <DmSurface role="region" className={styles.hero} aria-label="Товар">
        <ProductGallery image={image} name={title} />
        <div className={styles.identity}>
          {comparison.product.brand ? <p className={styles.brand}>{comparison.product.brand}</p> : null}
          <h1>{title}</h1>
          <div className={styles.choiceGroup}>
            <strong>Вариант товара</strong>
            {comparison.variants.length ? <div className={styles.choices} aria-label="Варианты товара">{comparison.variants.map(item => <DmButton key={item.id} aria-pressed={item.id === variant?.id} onClick={() => choose(item.id, "")}>{item.label || item.sku || "Основной вариант"}</DmButton>)}</div> : <p className={styles.muted}>Варианты пока не добавлены</p>}
          </div>
          <div className={styles.choiceGroup}>
            <label htmlFor="product-packaging"><strong>Фасовка</strong></label>
            {packages.length ? <DmSelect id="product-packaging" value={selectedPackage} disabled={!fresh} onChange={(_, data) => choose(variant?.id ?? "", data.value)}>{packages.map(([key, offer]) => <option key={key} value={key}>{packageLabel(offer)}</option>)}</DmSelect> : <p className={styles.muted}>{fresh ? "Нет фасовок с актуальной ценой" : "Проверяем доступные фасовки…"}</p>}
          </div>
        </div>
        <div className={styles.purchase}>
          {fresh && displayedOffer ? <><strong className={styles.price}>от {formatCatalogMoney(displayedOffer.price.amountMinor, displayedOffer.price.currency)}</strong>
            <p className={styles.caption}>За единицу продажи · без доставки</p></> : null}
          {!fresh && status !== "error" ? <LoadingState presentation="inline" label="Обновляем цены и наличие…" />
            : !fresh || !cheapestAvailable ? <p role="status">{status === "error" ? "Цены временно недоступны" : "Нет доступных предложений"}</p> : null}
          <p className={styles.deliveryCity}><VehicleTruck24Regular aria-hidden="true" />{delivery.city ? `Доставка: ${delivery.city.nameRu}` : "Выберите город доставки в шапке"}</p>
        </div>
      </DmSurface>
      <section id="product-information" className={styles.section} aria-label="Информация о товаре">
        <DmTabList className={styles.tabs} selectedValue={tab} onTabSelect={(_, data) => setTab(String(data.value))} aria-label="Информация о товаре">
          <Tab id="offers-tab" value="offers" aria-controls="supplier-offers">{fresh ? `Предложения (${offers.length})` : "Предложения"}</Tab>
          <Tab id="attributes-tab" value="attributes" aria-controls="attributes-panel">Характеристики</Tab>
          <Tab id="description-tab" value="description" aria-controls="description-panel">Описание</Tab>
          <Tab id="documents-tab" value="documents" aria-controls="documents-panel">Документы</Tab>
        </DmTabList>
        <div id="supplier-offers" className={styles.offersPanel} role="tabpanel" aria-labelledby="offers-tab" hidden={tab !== "offers"} tabIndex={0}>
            {fresh && offers.length > 1 ? <div className={styles.sort}>
              <DmSelect aria-label="Сортировка предложений" value={sort} onChange={(_, data) => setSort(data.value)}>
                <option value="cheapest">Сначала дешевле</option>
                <option value="expensive">Сначала дороже</option>
                <option value="supplier">По поставщику</option>
              </DmSelect>
            </div> : null}
          {status === "error" ? <ErrorState title="Не удалось загрузить предложения" description="Проверьте подключение и повторите попытку. Выбор товара сохранён." action={<DmButton onClick={() => setRevision(value => value + 1)}>Повторить загрузку</DmButton>} />
            : !fresh ? <LoadingState label="Загружаем актуальные предложения" />
            : !offers.length ? <EmptyState title="Предложений пока нет" description="Для этого варианта и города нет предложений с актуальной ценой. Попробуйте другой вариант или город." /> : null}
          {/* Keep the pending-write lock and outcome alive across selection/city changes. */}
          <SupplierOffers imageUrl={image?.src} offers={fresh ? supplierOffers : []} productName={`${title} · ${variant?.label ?? variant?.sku ?? ""}`} loginHref={loginHref} deliveryCity={delivery.city?.nameRu} comparison />
        </div>
        {tab !== "offers" && <DmSurface variant="section"><div id={`${tab}-panel`} role="tabpanel" aria-labelledby={`${tab}-tab`} tabIndex={0} className={styles.tabPanel}>
            {tab === "attributes" ? <><h2>Характеристики товара</h2>{facts.length ? <dl className={`${styles.facts} ${styles.detailsFacts}`}>{facts.map(([name, value], index) => <div key={`${name}-${index}`}><dt>{name}</dt><dd>{value}</dd></div>)}</dl> : <p className={styles.muted}>Характеристики пока не добавлены.</p>}</>
              : tab === "description" ? <><h2>Описание товара</h2><p className={styles.description}>{description || "Описание пока не добавлено."}</p>{description ? <p className={styles.caption}>Описание относится к линейке товара. Исполнение и комплектацию уточняйте по выбранному артикулу.</p> : null}{sourceUrl ? <a href={sourceUrl} target="_blank" rel="noreferrer">Источник описания ↗</a> : null}</>
              : <><h2>Документы на товар</h2>{documents.length ? <div className={styles.stack}>{documents.map(document => <div className={styles.document} key={document.href}><div className={styles.choiceGroup}><strong>{document.name}</strong><p className={styles.caption}>{document.description} · {document.format}</p></div><DmButton as="a" href={document.href} download aria-label={`Скачать: ${document.name}`}>Скачать PDF</DmButton></div>)}</div> : <p className={styles.muted}>Файлы документов пока не опубликованы. Запросите документы на выбранный товар у поставщика перед покупкой.</p>}</>}
        </div></DmSurface>}
      </section>
      {frontendFeatures.promotions ? <PromotionsStorefront productId={initial.product.id} returnUrl={currentReturn} hideEmpty /> : null}
    </main>
  </div>;
}
