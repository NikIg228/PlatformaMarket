"use client";
import type { ReactNode } from "react";
import type { OrderWorkflowResponse } from "@marketplace/schemas";
import { orderLineVat } from "@marketplace/schemas";
import { VatLineAmount, VatBreakdown } from "./vat-breakdown";
import { DmButton } from "./actions";
import { formatDate } from "./format";
import { formatMoney } from "./money";
import { formatPickupReadyAt, orderItemCount, orderOverview, type OrderDetailTab } from "./order-presentation";

export function OrderDetailOverview({ data, supplier, activeTab, onTab, confirmation, conversation }: {
  data: OrderWorkflowResponse; supplier: boolean; activeTab?: OrderDetailTab; onTab: (tab: OrderDetailTab) => void; confirmation?: ReactNode; conversation?: ReactNode;
}) {
  const view = orderOverview(data, supplier);
  const openCurrentStep = () => {
    if (data.status !== "PARTIALLY_CONFIRMED") { onTab(view.tab); return; }
    const items = document.getElementById(`order-items-${data.order.id}`);
    const disclosure = items?.closest("details");
    if (disclosure) disclosure.open = true;
    items?.focus();
  };
  return <section className={`dm-order-overview${view.terminal ? " dm-order-overview-terminal" : ""}`} aria-label="Текущее состояние заказа">
    <div className="dm-order-overview-main" data-attention={Boolean(view.action) || data.status === "AWAITING_CONFIRMATION" && supplier}><div><span className="dm-order-eyebrow">Текущий этап</span><h2>{view.title}</h2><p>{view.description}</p></div>
      <div className="dm-order-actions">{view.action && activeTab !== view.tab ? <DmButton appearance="subtle" onClick={openCurrentStep}>{view.action}</DmButton> : null}{conversation}</div>
    </div>
    {view.pickupReadyAt ? <p>Согласованный срок готовности: <time dateTime={view.pickupReadyAt}>{formatPickupReadyAt(view.pickupReadyAt)}</time></p> : null}
    {confirmation && !view.handoffOnHold ? <div className="dm-order-confirmation">{confirmation}</div> : null}
    {!view.terminal && data.status !== "DELIVERED" ? <ol className="dm-order-stages" aria-label="Этапы заказа">{view.steps.map((step, index) => <li key={step.label} data-state={step.state} aria-current={step.state === "current" ? "step" : undefined}><span aria-hidden="true">{step.state === "done" ? "✓" : index + 1}</span>{step.label}</li>)}</ol> : null}
    {view.openReturn && !view.handoffOnHold ? <div className="dm-order-return-note">Есть незавершённый возврат <DmButton appearance="subtle" onClick={() => onTab("returns")}>Открыть возврат</DmButton></div> : null}
  </section>;
}

export function OrderDetailItems({ data, action, hideHeading = false }: { data: OrderWorkflowResponse; action?: ReactNode; hideHeading?: boolean }) {
  return <section id={`order-items-${data.order.id}`} tabIndex={-1} className="dm-order-card" aria-label="Состав заказа">{!hideHeading ? <div className="dm-order-card-heading"><h2>Состав заказа</h2><span>{orderItemCount(data.order.items.length)}</span></div> : null}
    <div className="dm-order-items">{data.order.items.map(item => <article key={item.id} className="dm-order-item">
      <div><h3>{item.offer?.productVariant.product.canonicalName ?? "Товар"}</h3>{item.giftForItemId ? <span className="dm-order-eyebrow">Подарок</span> : null}<p>Заказано: {item.quantity} · Подтверждено: {item.acceptedQuantity ?? "—"}</p>{item.decisionReason ? <p>{item.decisionReason}</p> : null}</div>
      <div><strong>{formatMoney(item.totalPriceMinor, item.currency)}</strong><VatLineAmount tax={orderLineVat(item.offerSnapshot, item.totalPriceMinor)} currency={item.currency} /></div>
    </article>)}</div><div className="dm-order-total"><span>Сумма заказа</span><strong>{formatMoney(data.order.subtotalAmountMinor, data.order.currency)}</strong></div>
    <VatBreakdown lines={data.order.items.map(item => orderLineVat(item.offerSnapshot, item.totalPriceMinor))} currency={data.order.currency} />{action}
  </section>;
}

export function OrderDetailDocuments({ data, download }: { data: OrderWorkflowResponse; download: (id: string) => Promise<void> }) {
  const documents = [
    ...(data.invoiceDocumentId ? [{ id: data.invoiceDocumentId, title: "Счёт на оплату", detail: "PDF" }] : []),
    ...data.claims.flatMap((claim, index) => claim.documentId ? [{ id: claim.documentId, title: `Квитанция о переводе ${index + 1}`, detail: formatDate(claim.paidAt, true) }] : []),
  ];
  return <section className="dm-order-card"><h2>Документы по оплате</h2>{documents.length ? documents.map(doc => <div className="dm-order-document" key={doc.id}><div><strong>{doc.title}</strong><p>{doc.detail}</p></div><DmButton onClick={() => void download(doc.id)}>Скачать</DmButton></div>) : <p>Выставленный счёт и квитанции появятся здесь.</p>}<p className="dm-order-muted">Документы по возвратам доступны во вкладке «Возвраты».</p></section>;
}
