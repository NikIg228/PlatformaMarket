"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createOfferPriceTierSchema, parseOrderQuantity, type OfferPriceTier } from "@marketplace/schemas";
import { DmButton, DmField, DmInput } from "@marketplace/ui/controls";
import { formatDate, errorMessage } from "@marketplace/ui/format";
import { formatMoney } from "@marketplace/ui/money";
import { LoadingState } from "@marketplace/ui/loading-state";
import { ErrorState } from "@marketplace/ui/primitives";
import { usePermissions } from "@marketplace/ui/permissions";
import { saleTotal } from "../../../buyer-web/app/features/product-detail/model";
import { offerPriceMinor } from "../../../supplier-web/app/features/supplier-workspace/offer-editor-model";
import { EditorActions, responseStatus, useEditorGuard, type OfferEditorProps } from "./offer-editor-shared";
import { useWorkspace } from "./workspace";
import styles from "./offer-editors.module.css";

function tierDraft(minimum: string, maximum: string, price: string) {
  try {
    return createOfferPriceTierSchema.safeParse({ minimumQuantity: parseOrderQuantity(minimum),
      maximumQuantity: maximum ? parseOrderQuantity(maximum) ?? NaN : null, unitPriceMinor: offerPriceMinor(price), currency: "KZT" }).data;
  } catch {
    return undefined;
  }
}

function tierPreview(price: number, min: number) {
  const priceForQuantity = saleTotal(String(price), String(min));
  if (!priceForQuantity) return null;
  const [whole, fraction = ""] = priceForQuantity.split(".");
  const rounding = Number(fraction[0] ?? "0") >= 5 ? BigInt(1) : BigInt(0);
  return formatMoney(BigInt(whole!) + rounding);
}

export function OfferPriceTierEditor(props: OfferEditorProps) {
  const { offer, footer, onCancel, onSaved } = props;
  const { api, organizationId } = useWorkspace();
  const has = usePermissions();
  const formId = useId();
  const [tiers, setTiers] = useState<OfferPriceTier[] | null>(null);
  const [minimum, setMinimum] = useState(""), [maximum, setMaximum] = useState(""), [price, setPrice] = useState("");
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState(""), [saveError, setSaveError] = useState("");
  const flight = useRef(false);
  const allowed = has("pricing.manage", "catalog.offer.edit") && ["MANUAL", "IMPORT"].includes(offer.sourceType);
  const input = tierDraft(minimum, maximum, price);
  const preview = input && tierPreview(input.unitPriceMinor, input.minimumQuantity);
  useEditorGuard(props, Boolean(minimum || maximum || price), busy);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    void api.listSupplierOfferPriceTiers(organizationId, offer.id, controller.signal).then(result => {
      if (!controller.signal.aborted) setTiers(result);
    }).catch(cause => { if (!controller.signal.aborted) setLoadError(errorMessage(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, organizationId, offer.id, revision]);

  async function save() {
    if (!input || !allowed || flight.current || loading || loadError) return;
    flight.current = true;
    setBusy(true);
    setSaveError("");
    try {
      await api.addSupplierOfferPriceTier(organizationId, offer.id, input);
      setMinimum(""); setMaximum(""); setPrice("");
      await onSaved("Ступень цены сохранена.");
    } catch (cause) {
      const status = responseStatus(cause);
      setSaveError(!status || status >= 500 || status === 408 ? "Сохранение не подтвердилось. Проверьте обновлённый список ступеней." : errorMessage(cause));
      setRevision(value => value + 1);
    } finally {
      flight.current = false;
      setBusy(false);
    }
  }

  return <form id={formId} className={styles.form} onSubmit={event => { event.preventDefault(); void save(); }}>
    <p className={styles.hint}>Цена выбранной ступени применяется ко всему количеству позиции.</p>
    {loading ? <LoadingState presentation="inline" label="Загружаем ступени цены…" /> : null}
    {loadError ? <ErrorState description={loadError} action={<DmButton onClick={() => setRevision(value => value + 1)}>Повторить загрузку</DmButton>} /> : null}
    {tiers?.length ? <dl className={styles.readOnly}>{tiers.map(tier => <div key={tier.id}>
      <dt>{tier.maximumQuantity ? `${tier.minimumQuantity}–${tier.maximumQuantity}` : `От ${tier.minimumQuantity}`} {offer.saleUnit?.symbol ?? "ед."}</dt>
      <dd>{formatMoney(tier.unitPriceMinor, tier.currency)} за единицу{tier.validTo ? ` до ${formatDate(tier.validTo)}` : ""}</dd>
    </div>)}</dl> : !loading && !loadError ? <p>Ступеней цены пока нет.</p> : null}
    <div className={styles.fields}>
      <DmField label="От какого количества" required><DmInput inputMode="decimal" value={minimum} disabled={busy || !allowed} onChange={(_, data) => setMinimum(data.value)} /></DmField>
      <DmField label="До какого количества"><DmInput inputMode="decimal" value={maximum} disabled={busy || !allowed} onChange={(_, data) => setMaximum(data.value)} /></DmField>
    </div>
    <DmField label="Цена за единицу, ₸" required><DmInput inputMode="decimal" value={price} disabled={busy || !allowed} onChange={(_, data) => setPrice(data.value)} /></DmField>
    {maximum && minimum && Number(maximum.replace(",", ".")) < Number(minimum.replace(",", ".")) ? <p role="alert">Верхняя граница должна быть не меньше нижней.</p> : null}
    {preview && input ? <div className={styles.summary} role="status"><span>Сумма за {input.minimumQuantity} ед.</span><strong>{preview}</strong></div> : null}
    {saveError ? <ErrorState description={saveError} /> : null}
    <EditorActions host={footer}>
      <DmButton disabled={busy} onClick={onCancel}>Отмена</DmButton>
      <DmButton type="submit" form={formId} appearance="primary" disabled={!input || !allowed || busy || loading || Boolean(loadError)}>{busy ? "Сохраняем…" : "Сохранить ступень"}</DmButton>
    </EditorActions>
  </form>;
}
