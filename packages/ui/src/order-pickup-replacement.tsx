"use client";
import { useId, useRef, useState } from "react";
import type { OrderWorkflowResponse, WorkspaceOffer, WorkspaceOfferPage, WorkspaceOfferQuery } from "@marketplace/schemas";
import { DmButton } from "./actions";
import { DmField, DmInput, DmSelect } from "./controls";
import { DmSearch } from "./dm-search";
import { errorMessage } from "./format";
import { formatMoney } from "./money";
import { formatPickupReadyAt } from "./order-presentation";
import type { WorkflowAction } from "./order-workflow-command";
import { DmFeedback } from "./primitives";

export type ReplacementOfferLookup = (query: WorkspaceOfferQuery) => Promise<WorkspaceOfferPage>;
type ActionProps = { data: OrderWorkflowResponse; busy: boolean; perform: (action: WorkflowAction) => Promise<void> };

export function PickupReplacementForm({ data, busy, perform, lookup, retryItemId }: ActionProps & { lookup: ReplacementOfferLookup; retryItemId?: string }) {
  const originals = data.order.items.filter(item => Number(item.acceptedQuantity) >= 1);
  const [originalId, setOriginalId] = useState(retryItemId ?? (originals.length === 1 ? originals[0].id : ""));
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<WorkspaceOffer[] | null>(null);
  const [selection, setSelection] = useState("");
  const [reason, setReason] = useState("");
  const [readyAt, setReadyAt] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const searchVersion = useRef(0);
  const originalControl = useId();
  const replacementControl = useId();
  const original = originals.find(item => item.id === originalId);
  const candidates = results?.filter(item => item.status === "ACTIVE" && item.productVariantId !== original?.productVariantId &&
    item.inventoryBalances.some(balance => balance.warehouseId === original?.warehouseId && balance.source === "MANUAL" &&
      balance.freshnessStatus === "FRESH" && Number(balance.quantityAvailable) >= 1));
  const replacement = candidates?.find(item => item.id === selection);
  const date = readyAt ? new Date(`${readyAt}+05:00`) : null;
  const submit = () => {
    if (!original || !replacement || !date || !Number.isFinite(date.getTime())) return;
    void perform({ action: "PROPOSE_PICKUP_DEFECT_REPLACEMENT", orderItemId: original.id,
      replacementOfferId: replacement.id, reason, readyAt: date.toISOString() });
  };
  async function search(text: string) {
    const version = ++searchVersion.current;
    setLoading(Boolean(text));
    setError("");
    setSelection("");
    setResults(null);
    if (!text) return;
    try {
      const page = await lookup({ q: text, limit: 25, publication: "published" });
      if (version === searchVersion.current) setResults(page.items);
    } catch (cause) {
      if (version === searchVersion.current) setError(errorMessage(cause));
    } finally {
      if (version === searchVersion.current) setLoading(false);
    }
  }
  return <>
    <DmField label={{ htmlFor: originalControl, children: "Какую позицию заменить" }} hint="Можно заменить одну единицу по той же цене.">
      <DmSelect id={originalControl} value={originalId} disabled={busy || Boolean(retryItemId)} onChange={event => { setOriginalId(event.target.value); setSelection(""); }}>
        <option value="">Выберите позицию</option>
        {originals.map(item => <option key={item.id} value={item.id}>{item.offer?.productVariant.product.canonicalName ?? "Товар"}</option>)}
      </DmSelect>
    </DmField>
    {original ? <p>Цена за единицу и за аналог: <strong>{formatMoney(original.unitPriceMinor, data.order.currency)}</strong></p> : null}
    <DmSearch aria-label="Поиск товара на замену" placeholder="Название или артикул" value={query} maxLength={160} fullWidth
      copy={{ clear: "Очистить поиск", search: "Найти аналог" }} disabled={busy || !original} pending={loading} onChange={setQuery}
      onSearch={value => void search(value)} />
    {loading ? <p role="status">Ищем товары на складе самовывоза.</p> : null}
    {error ? <DmFeedback tone="danger" presentation="inline" title="Не удалось найти аналог" description={error} /> : null}
    {candidates?.length ? <DmField label={{ htmlFor: replacementControl, children: "Товар на замену" }}>
      <DmSelect id={replacementControl} value={selection} disabled={busy} onChange={event => setSelection(event.target.value)}>
        <option value="">Выберите аналог</option>
        {candidates.map(item => <option key={item.id} value={item.id}>{item.productVariant.product.canonicalName}{item.supplierSku ? ` (${item.supplierSku})` : ""}{item.packaging?.name ? `, ${item.packaging.name}` : ""}</option>)}
      </DmSelect>
    </DmField> : results ? <p role="status">Совпадений с доступным остатком на этом складе нет. Уточните название или артикул.</p> : null}
    <DmField label="Опишите брак"><DmInput disabled={busy} maxLength={2000} value={reason} onChange={(_, field) => setReason(field.value)} /></DmField>
    <DmField label="Дата и время готовности аналога" hint="Время Казахстана (UTC+5)">
      <DmInput type="datetime-local" disabled={busy} value={readyAt} onChange={(_, field) => setReadyAt(field.value)} />
    </DmField>
    <DmButton disabled={busy || !replacement || reason.trim().length < 3 || !date || !Number.isFinite(date.getTime())} onClick={submit}>
      {retryItemId ? "Отправить новое предложение" : "Предложить замену"}
    </DmButton>
  </>;
}

type DefectProposal = NonNullable<OrderWorkflowResponse["pickupDefectWait"]>;
const replacementStatus: Record<DefectProposal["status"], string> = {
  PROPOSED: "Ожидаем решения клиники. Выдача приостановлена.",
  DECLINED: "Клиника отклонила замену. Выдача остаётся приостановленной.",
  AWAITING_STOCK: "Выдача приостановлена до закрепления товара.",
  STOCK_SECURED: "Замена согласована, аналог закреплён.",
  EXPIRED: "Предложение истекло. Выдача приостановлена, оплата сохранена. Market подключился к решению.",
  SUPERSEDED_BY_REDUCTION: "Предложение о замене истекло. Поставщик предложил уменьшить заказ.",
};

export function PickupReplacementCard({ data, busy, perform, proposal, canDecide }: ActionProps & {
  proposal: DefectProposal & { replacement: NonNullable<DefectProposal["replacement"]> }; canDecide: boolean;
}) {
  const replacement = proposal.replacement;
  const response = proposal.replacementResponse;
  const original = data.order.items.find(item => item.id === proposal.orderItemId);
  return <article>
    <h3>Замена товара из-за брака</h3>
    <p>{replacementStatus[proposal.status]}</p>
    <p>{proposal.reason}</p>
    <dl>
      <dt>Заменяемая позиция</dt><dd>{replacement.originalName}, {proposal.quantity} ед.</dd>
      <dt>Аналог</dt><dd>{replacement.name}{replacement.sku ? ` (${replacement.sku})` : ""}, {proposal.quantity} ед.{replacement.unit ? ` (${replacement.unit})` : ""}</dd>
      <dt>Цена аналога</dt><dd>{formatMoney(replacement.unitPriceMinor, replacement.currency)} за ед.</dd>
      <dt>Сумма заказа при замене</dt><dd>{formatMoney(replacement.orderTotalMinor, replacement.currency)}
        {proposal.status === "EXPIRED" || proposal.status === "SUPERSEDED_BY_REDUCTION" ? null : ". За замену доплата и возврат не требуются."}</dd>
      <dt>Прежний срок готовности</dt><dd><time dateTime={proposal.originalReadyAt}>{formatPickupReadyAt(proposal.originalReadyAt)}</time></dd>
      <dt>{proposal.acceptedAt ? "Согласованный срок готовности" : "Предложенный срок готовности"}</dt>
      <dd><time dateTime={proposal.proposedReadyAt}>{formatPickupReadyAt(proposal.proposedReadyAt)}</time></dd>
      {response ? <>
        <dt>Срок ответа на предложение</dt><dd><time dateTime={response.deadlineAt}>{formatPickupReadyAt(response.deadlineAt)}</time></dd>
      </> : null}
    </dl>
    {proposal.acceptedAt && original ? <p>Исходный товар к выдаче: {original.acceptedQuantity} ед.</p> : null}
    {canDecide && proposal.status === "PROPOSED" ? <div className="dm-order-actions">
      <DmButton appearance="primary" disabled={busy} onClick={() => void perform({ action: "DECIDE_PICKUP_DEFECT_REPLACEMENT", accepted: true, revision: response?.revision })}>Согласовать замену</DmButton>
      <DmButton disabled={busy} onClick={() => void perform({ action: "DECIDE_PICKUP_DEFECT_REPLACEMENT", accepted: false, revision: response?.revision })}>Отклонить замену</DmButton>
    </div> : null}
    {proposal.status === "DECLINED" ? <p>Чтобы согласовать дальнейшие действия, обратитесь в поддержку.</p> : null}
  </article>;
}
