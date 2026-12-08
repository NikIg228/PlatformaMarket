"use client";

import { useState } from "react";
import { parseFulfillmentQuantity, type OrderWorkflowResponse } from "@marketplace/schemas";
import { DmButton } from "./actions";
import { DmField, DmInput } from "./controls";
import { formatMoney } from "./money";
import { Section } from "./primitives";
import type { WorkflowAction } from "./order-workflow-command";

const labels = { PENDING: "Ожидает согласия клиники", ACCEPTED: "Согласована и оплачена", REJECTED: "Отклонена клиникой", SUPERSEDED: "Весь заказ оплачен", STOCK_REVIEW: "Резерв снят, требуется сверка" };

export function OrderPaidPartsPanel({ data, supplier, buyer, busy, canAct, perform }: {
  data: OrderWorkflowResponse; supplier: boolean; buyer: boolean; busy: boolean;
  canAct: (action: WorkflowAction["action"]) => boolean;
  perform: (action: WorkflowAction) => Promise<void>;
}) {
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const parts = data.paidParts ?? [];
  const mayPropose = supplier && data.canProposePaidPart && canAct("PROPOSE_PAID_PART");
  if (!parts.length && !mayPropose) return null;
  const { items, currency } = data.order;
  const titles = new Map(items.map((item, index) => [item.id, item.offer?.productVariant.product.canonicalName ?? `Позиция ${index + 1}`]));
  const available = items.map(item => ({ item, remaining: (Math.round(Number(item.acceptedQuantity) * 1e6) - Math.round(Number(item.paidPartQuantity ?? 0) * 1e6)) / 1e6 })).filter(line => line.remaining > 0);
  const selected = available.filter(({ item }) => quantities[item.id]?.trim()).map(({ item, remaining }) => {
    const quantity = quantities[item.id].trim().replace(",", ".");
    return { itemId: item.id, quantity, valid: parseFulfillmentQuantity(quantity, remaining, false) !== null };
  });
  const canAccept = data.paymentStatus === "UNPAID" && !["DUE", "EXPIRED"].includes(data.reservationState?.status ?? "");
  return <Section title="Оплаченные части заказа">
    {parts.map(part => <div key={part.id} className="dm-order-card">
      <strong>{labels[part.status]} · {formatMoney(part.amountMinor, currency)}</strong>
      <ul>{part.items.map(line => <li key={line.itemId}>{titles.get(line.itemId)} · {line.quantity}</li>)}</ul>
      {part.deliveryAmountMinor !== "0" ? <p>В том числе согласованная доставка {formatMoney(part.deliveryAmountMinor, currency)}</p> : null}
      {buyer && part.status === "PENDING" && canAct("DECIDE_PAID_PART") ? <>
        <p>Согласие разрешит отгрузку только перечисленных позиций и количеств.</p>
        <DmButton appearance="primary" disabled={busy || !canAccept} onClick={() => void perform({ action: "DECIDE_PAID_PART", partId: part.id, accepted: true })}>Согласовать оплаченную часть</DmButton>{" "}
        <DmButton disabled={busy} onClick={() => void perform({ action: "DECIDE_PAID_PART", partId: part.id, accepted: false })}>Отклонить часть</DmButton>
      </> : null}
    </div>)}
    {data.paymentStatus === "UNPAID" && data.paymentSummary ? <p>Остаток по счёту {formatMoney(data.paymentSummary.remainingAmountMinor, currency)}</p> : null}
    {mayPropose ? <>
      <p>Укажите, какое количество можно отгрузить в пределах подтверждённой суммы. Остальные позиции останутся в заказе.</p>
      {available.map(({ item, remaining }) => <DmField key={item.id} label={`Количество к согласованию · ${titles.get(item.id)} · до ${remaining}`}>
        <DmInput inputMode="decimal" maxLength={19} disabled={busy} value={quantities[item.id] ?? ""} onChange={(_, input) => setQuantities(current => ({ ...current, [item.id]: input.value }))}/>
      </DmField>)}
      <DmButton appearance="primary" disabled={busy || !selected.length || selected.some(line => !line.valid)} onClick={() => void perform({ action: "PROPOSE_PAID_PART", items: selected.map(({ itemId, quantity }) => ({ itemId, quantity })) })}>Предложить оплаченную часть</DmButton>
    </> : null}
  </Section>;
}
