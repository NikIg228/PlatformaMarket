"use client";
import React, { useEffect, useState } from "react";
import { DmButton } from "@marketplace/ui/actions";
import { StatusTag } from "@marketplace/ui/primitives";
import type { SearchMedia, SearchProduct } from "../../catalog-search-types";
import { formatCatalogMoney, selectCatalogOffer } from "../../catalog/catalog-view-model";
import { catalogCardPresentation } from "./catalog-card-presentation";
import { compactProductTitle } from "../../catalog/product-title";
import { catalogPromotionMark } from "./catalog-promotion-mark";
import { rememberCatalogPosition } from "./catalog-position";
import styles from "./compact-catalog.module.css";
export function CompactProductCard({ product, returnUrl, imageSource }: { product: SearchProduct; returnUrl: string; imageSource: (media?: SearchMedia) => string | null }) {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const [failedThumbnail, setFailedThumbnail] = useState<string | null>(null);
  const href = `/products/${product.id}?returnTo=${encodeURIComponent(returnUrl)}`;
  const image = imageSource(product.media?.[0]);
  const thumbnail = process.env.NEXT_PUBLIC_UNIFIED_APP === "true"
    && image && /^\/catalog\/products\/[a-f0-9-]{36}\.webp$/i.test(image)
    ? image.replace("/catalog/products/", "/catalog/thumbnails/")
    : null;
  const source = thumbnail && failedThumbnail !== thumbnail ? thumbnail : image;
  const offer = selectCatalogOffer(product);
  const presentation = catalogCardPresentation(product);
  const title = compactProductTitle(product.name, product.catalogName);
  const [now, setNow] = useState(() => Date.now());
  const promotion = catalogPromotionMark(product, now);
  const hasPromotion = Boolean(promotion);
  useEffect(() => {
    if (!hasPromotion) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [hasPromotion]);
  return <article className={styles.frame} data-testid="product-card" data-catalog-product={product.id}><a className={styles.card} aria-label={`Открыть карточку: ${title}`} href={`/products/${product.id}?returnTo=${encodeURIComponent(returnUrl)}`} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0) rememberCatalogPosition(returnUrl, product.id, event.currentTarget.closest("article")!); }}>
    <div className={styles.photo}>{source && failedSource !== source
      ? <img src={source} alt={title} loading="lazy" onError={() => {
        if (source === thumbnail) setFailedThumbnail(source);
        else setFailedSource(source);
      }} />
      : <span>Фото пока нет</span>}</div>
    {promotion ? <div className={styles.promotionMark} title={promotion.description}><StatusTag tone="success">{promotion.label}</StatusTag></div> : null}
    {presentation.brand ? <p className={styles.brand}>{presentation.brand}</p> : null}
    <h2>{title}</h2>
    {presentation.parameters ? <p className={styles.parameters}>{presentation.parameters}</p> : null}
    {product.manufacturerSku ? <p className={styles.sku}>Артикул: {product.manufacturerSku}</p> : null}
    <div className={styles.priceLine}><strong className={styles.price}>{offer ? `${product.offers.length > 1 ? "от " : ""}${formatCatalogMoney(offer.priceMinor, offer.currency ?? "KZT")}` : "Цена уточняется"}</strong>{offer?.packaging.name ? <span> / {offer.packaging.name}</span> : null}</div>
  </a><div className={styles.stockLine}><span>{presentation.supplierLabel}</span><span data-available={presentation.available}>{presentation.available ? "В наличии" : "Нет в наличии"}</span></div><div className={styles.quickActions}>
    <DmButton as="a" href={href} appearance="primary" aria-label={`Подробнее: ${title}`}
      onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0) rememberCatalogPosition(returnUrl, product.id, event.currentTarget.closest("article")!); }}>Подробнее</DmButton>
  </div>
  </article>;
}
