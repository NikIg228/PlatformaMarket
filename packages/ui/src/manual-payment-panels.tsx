"use client";
import {parseFulfillmentQuantity, orderLineQuantityLimit} from "@marketplace/schemas";
import { DmCheckbox } from "./controls";
import { useId, useState } from "react";
import type { OrderWorkflowResponse } from "@marketplace/schemas";
import { orderItemPromotion, giftForPromotionQuantity } from "@marketplace/schemas/promotion-snapshot";
import { DmButton, DmDisclosureSummary } from "./actions";
import { DmField, DmInput } from "./controls";
import { DmFeedback, Section } from "./primitives";
import { formatDate } from "./format";
import { formatMoney } from "./money";
import { parseMoneyInput, moneyInputValue } from "./money";
import type { WorkflowAction } from "./order-workflow-command";

type Shared = { data: OrderWorkflowResponse; busy: boolean; canAct: (action: WorkflowAction["action"]) => boolean; perform: (action: WorkflowAction) => Promise<void> };
const statuses: Record<string, string> = { PENDING: "Ожидает проверки", NEEDS_INFORMATION: "Запрошено уточнение", NOT_RECEIVED: "Проверено — не поступило", DISPUTED: "Спор по переводу", CONFIRMED: "Поступление подтверждено" };

export function PaymentSummaryPanel({ data, compact = false, showConfigurationWarning = true }: { data: OrderWorkflowResponse; compact?: boolean; showConfigurationWarning?: boolean }) {
  const summary = data.paymentSummary;
  if (!summary) return null;
  const receivedRefunds = (data.returns ?? []).filter(value => value.status === "REFUND_RECEIVED");
  const refunded = receivedRefunds.reduce((sum, value) => sum + BigInt(value.amountMinor), BigInt(0));
  const overpaidRefunded = receivedRefunds.filter(value => value.kind === "OVERPAYMENT" || value.kind === "CANCELLATION").reduce((sum, value) => sum + BigInt(value.amountMinor), BigInt(0));
  const outstandingOverpaid = BigInt(summary.overpaidAmountMinor) - overpaidRefunded;
  return <Section title="Расчёт оплаты"><dl>
    <dt>Сумма заказа</dt><dd>{formatMoney(data.order.subtotalAmountMinor, data.order.currency)}</dd>
    <dt>Поставщик подтвердил получение</dt><dd>{formatMoney(summary.confirmedAmountMinor, data.order.currency)}</dd>
    <dt>{data.correctionPending ? "Остаток до решения по исправлению" : data.manualInvoiceReservation?.releasedAt ? "Разница по исходному счёту" : data.manualInvoiceReservation && data.claims.some(claim => claim.status !== "CONFIRMED") ? "Сумма к сверке по счёту" : "Осталось оплатить"}</dt><dd>{formatMoney(["CANCELLED", "REJECTED"].includes(data.status) ? "0" : summary.remainingAmountMinor, data.order.currency)}</dd>
    <dt>Переплата к возврату</dt><dd>{formatMoney(outstandingOverpaid > BigInt(0) ? outstandingOverpaid.toString() : "0", data.order.currency)}</dd>
    {refunded > BigInt(0) ? <><dt>Клиника подтвердила получение возвратов</dt><dd>{formatMoney(refunded.toString(), data.order.currency)}</dd></> : null}
  </dl>{!compact ? <p>Квитанции не входят в полученную сумму до проверки поставщиком. Сборка доступна после полной оплаты. Переплата учитывается отдельно и не переносится на другие заказы.</p> : null}
    {showConfigurationWarning && data.paymentReviewConfigured === false ? <DmFeedback tone="warning" title="Настройте напоминания о проверке оплаты" description="Назначьте ответственных и рабочие часы в настройках проверки оплаты." /> : null}
  </Section>;
}

export function LateTransferActions({ data, busy, canAct, perform }: Shared) {
  const [reference, setReference] = useState("");
  const [amount, setAmount] = useState("");
  const [paidAt, setPaidAt] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState("");
  if (data.paymentStatus !== "UNPAID" || data.claims.some(claim => claim.status !== "CONFIRMED")) return null;
  const amountMinor = parseMoneyInput(amount);
  const date = new Date(paidAt);
  return <Section title="Позднее поступление">
    {canAct("RECORD_LATE_TRANSFER") ? <details className="dm-order-disclosure">
      <DmDisclosureSummary>Зафиксировать поступление по выписке</DmDisclosureSummary>
      <DmField label="Номер банковской операции"><DmInput value={reference} disabled={busy} onChange={(_, value) => { setReference(value.value); setConfirmed(false); }} /></DmField>
      <DmField label={`Поступило, ${data.order.currency}`}><DmInput value={amount} inputMode="decimal" disabled={busy} onChange={(_, value) => { setAmount(value.value); setConfirmed(false); }} /></DmField>
      <DmField label="Дата и время поступления"><DmInput type="datetime-local" value={paidAt} disabled={busy} onChange={(_, value) => { setPaidAt(value.value); setConfirmed(false); }} /></DmField>
      <DmCheckbox label="Поступление проверено по банковской выписке" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />
      <DmButton disabled={busy || !confirmed || reference.trim().length < 3 || !amountMinor || !Number.isFinite(+date)} onClick={() => {
        if (amountMinor && Number.isFinite(+date)) void perform({ action: "RECORD_LATE_TRANSFER", bankReference: reference, paidAt: date.toISOString(), receivedAmountMinor: amountMinor });
      }}>Зафиксировать поступление</DmButton>
    </details> : null}
    {data.manualInvoiceReservation?.releasedAt && data.claims.length > 0 && data.paymentSummary?.confirmedAmountMinor !== "0" && canAct("DECLARE_LATE_REFUND") ? <details className="dm-order-disclosure">
      <DmDisclosureSummary>Оформить возврат за неисполненный заказ</DmDisclosureSummary>
      <DmField label="Причина возврата"><DmInput value={reason} disabled={busy} onChange={(_, value) => setReason(value.value)} /></DmField>
      <DmButton disabled={busy || reason.trim().length < 3} onClick={() => void perform({ action: "DECLARE_LATE_REFUND", reason })}>Зафиксировать обязательство возврата</DmButton>
    </details> : null}
  </Section>;
}

export function TransferReviewPanel(props: Shared & { supplier: boolean; party: boolean; download: (id: string) => Promise<void> }) {
  const [question, setQuestion] = useState("");
  if (!props.data.claims.length) return null;
  const unsettled = props.data.claims.some(claim => claim.status !== "CONFIRMED");
  return <Section title="Проверка перевода">
    {props.data.claims.map((claim, index) => <TransferReview key={claim.id} {...props} claim={claim} index={index + 1} />)}
    {props.supplier && unsettled ? <details className="dm-order-disclosure"><DmDisclosureSummary>Запросить уточнение у клиники</DmDisclosureSummary><DmField label="Что нужно уточнить по оплате"><DmInput value={question} disabled={props.busy} onChange={(_, d) => setQuestion(d.value)} /></DmField>
      <DmButton disabled={props.busy || !props.canAct("REQUEST_PAYMENT_DETAILS") || question.trim().length < 3} onClick={() => void props.perform({ action: "REQUEST_PAYMENT_DETAILS", comment: question })}>Запросить уточнение</DmButton></details> : null}
  </Section>;
}

function TransferReview({ claim, index, busy, supplier, party, canAct, perform, download }: Shared & { claim: OrderWorkflowResponse["claims"][number]; index: number; supplier: boolean; party: boolean; download: (id: string) => Promise<void> }) {
  const [amount, setAmount] = useState(() => moneyInputValue(claim.amountMinor));
  const [acknowledged, setAcknowledged] = useState(false);
  const [nextCheck, setNextCheck] = useState("");
  const [reason, setReason] = useState("");
  const checkId = useId();
  const received = parseMoneyInput(amount);
  const nextDate = nextCheck ? new Date(nextCheck) : null;
  const validNextDate = nextDate && Number.isFinite(nextDate.getTime()) && nextDate.getTime() > Date.now() && nextDate.getTime() <= Date.now() + 7 * 86400000;
  const documentId = claim.documentId;
  return <article className="dm-order-transfer-review">
    <h3>Перевод {index} · {claim.status === "CONFIRMED" && claim.receivedAmountMinor === "0" ? "Исправлено, поступления нет" : statuses[claim.status] ?? claim.status}</h3>
    <p>{formatDate(claim.paidAt, true)} · Заявлено {formatMoney(claim.amountMinor, claim.currency)}{claim.status === "CONFIRMED" ? ` · Получено ${formatMoney(claim.receivedAmountMinor ?? claim.amountMinor, claim.currency)}` : ""}</p>
    {claim.comment ? <p>{claim.comment}</p> : null}
    {claim.checkedAt ? <p>Проверено {formatDate(claim.checkedAt, true)}. {claim.nextCheckAt ? `Следующая проверка: ${formatDate(claim.nextCheckAt, true)}.` : ""}</p> : null}
    {claim.supportTicketId ? <p>Обращение в поддержку создано. Поддержка координирует проверку; поступление денег подтверждает поставщик.</p> : null}
    {documentId ? <DmButton appearance="subtle" onClick={() => void download(documentId)}>Скачать квитанцию</DmButton> : <p>Квитанция не приложена.</p>}
    {claim.status !== "CONFIRMED" && party ? <>
      {supplier ? <>
        <DmField label={`Фактически поступило по переводу ${index}, ${claim.currency}`} validationState={amount && !received ? "error" : "none"} validationMessage={amount && !received ? "Укажите положительную сумму с точностью до двух знаков" : undefined}>
          <DmInput inputMode="decimal" value={amount} disabled={busy} onChange={(_, d) => { setAmount(d.value); setAcknowledged(false); }} />
        </DmField>
        <DmCheckbox id={checkId} checked={acknowledged} disabled={busy} onChange={e => setAcknowledged(e.target.checked)} label="Проверено по счёту поставщика: указанная сумма действительно поступила" />
        <DmButton appearance="primary" disabled={busy || !canAct("CONFIRM_TRANSFER") || !received || !acknowledged} onClick={() => received && void perform({ action: "CONFIRM_TRANSFER", claimId: claim.id, receivedAmountMinor: received })}>Подтвердить получение денег</DmButton>
      </> : null}
      <details className="dm-order-disclosure"><DmDisclosureSummary>Проблема с переводом</DmDisclosureSummary>
      {supplier ? <DmField label={`Следующая проверка перевода ${index}`} hint="Укажите местные дату и время в пределах семи дней"><DmInput type="datetime-local" value={nextCheck} disabled={busy} onChange={(_, d) => setNextCheck(d.value)} /></DmField> : null}
      <DmField label={`Комментарий к проверке или спору по переводу ${index}`}><DmInput value={reason} disabled={busy} onChange={(_, d) => setReason(d.value)} /></DmField>
      {supplier ? <DmButton disabled={busy || !canAct("RECORD_TRANSFER_CHECK") || !validNextDate || reason.trim().length < 3} onClick={() => nextDate && void perform({ action: "RECORD_TRANSFER_CHECK", claimId: claim.id, nextCheckAt: nextDate.toISOString(), comment: reason })}>Проверено — деньги не поступили</DmButton> : null}
      {claim.status !== "DISPUTED" ? <DmButton disabled={busy || !canAct("OPEN_PAYMENT_DISPUTE") || reason.trim().length < 3} onClick={() => void perform({ action: "OPEN_PAYMENT_DISPUTE", claimId: claim.id, reason })}>Открыть спор по переводу</DmButton> : null}
      </details>
    </> : null}
  </article>;
}

export function PaymentReductionPanel({ data, busy, organizationId, canAct, perform }: Shared & { organizationId: string }) {
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const pending = data.reductions?.find(reduction => reduction.status === "PENDING");
  const hasActivePart = data.paidParts?.some(part => ["PENDING", "ACCEPTED"].includes(part.status));
  const promotionOrder = data.order.items.some(item => orderItemPromotion(item.offerSnapshot));
  const mayPropose = !hasActivePart && data.paymentStatus === "UNPAID" && (promotionOrder ? ["CONFIRMED", "AWAITING_PAYMENT"].includes(data.status) : data.status === "AWAITING_PAYMENT" && data.claims.length > 0) && data.claims.every(claim => claim.status === "CONFIRMED") && !pending;
  const proposedQuantity = (item: OrderWorkflowResponse["order"]["items"][number]) => {
    if (organizationId === data.order.buyerOrganizationId && item.giftForItemId) {
      const parent = data.order.items.find(parent => parent.id === item.giftForItemId);
      const promotion = orderItemPromotion(parent?.offerSnapshot);
      if (parent && promotion?.buyQuantity && promotion.giftPerGroup) {
        try { return giftForPromotionQuantity(quantities[parent.id] ?? parent.acceptedQuantity ?? "0", promotion.buyQuantity, promotion.giftPerGroup, item.acceptedQuantity ?? "0"); }
        catch { return item.acceptedQuantity ?? "0"; }
      }
    }
    return quantities[item.id] ?? item.acceptedQuantity ?? "0";
  };
  const invalidQuantity = data.order.items.some(item => { const n = parseFulfillmentQuantity(proposedQuantity(item), orderLineQuantityLimit(item.acceptedQuantity ?? "0", item.giftForItemId)); return n === null || n > Number(item.acceptedQuantity); });
  const names: Record<string, string> = { PENDING: "Ожидает согласия другой стороны", ACCEPTED: "Согласовано", REJECTED: "Отклонено", SUPERSEDED: "Закрыто после полной оплаты" };
  if (!mayPropose && !data.reductions?.length) return null;
  return <Section title="Согласование уменьшения заказа">
    <p>{promotionOrder ? "До полной оплаты можно согласовать уменьшение покупки. При изменении клиникой количества подарок пересчитывается по правилу N+M." : "После подтверждённой недоплаты можно уменьшить количества."} Изменение вступит в силу только после согласия второй стороны. Прежний счёт останется в истории, поставщик выставит новый.</p>
    {data.reductions?.map(reduction => <article key={reduction.id}>
      <h3>{names[reduction.status]}</h3><p>{formatMoney(reduction.previousAmountMinor, data.order.currency)} → {formatMoney(reduction.proposedAmountMinor, data.order.currency)} · {reduction.reason}</p>
      <ul>{reduction.items.map(line => <li key={line.itemId}>{data.order.items.find(item => item.id === line.itemId)?.offer?.productVariant.product.canonicalName ?? "Товар"}: {line.previousQuantity} → {line.acceptedQuantity}; {formatMoney(line.totalPriceMinor, data.order.currency)}</li>)}</ul>
      {reduction.status === "PENDING" && reduction.proposedByOrganizationId !== organizationId ? <>
        <DmCheckbox checked={acknowledged} disabled={busy} onChange={e => setAcknowledged(e.target.checked)} label="Согласен с новым составом и суммой" />
        <DmButton disabled={busy || !canAct("DECIDE_PAYMENT_REDUCTION") || !acknowledged} onClick={() => void perform({ action: "DECIDE_PAYMENT_REDUCTION", reductionId: reduction.id, accepted: true })}>Принять уменьшение</DmButton>
        <DmButton disabled={busy || !canAct("DECIDE_PAYMENT_REDUCTION")} onClick={() => void perform({ action: "DECIDE_PAYMENT_REDUCTION", reductionId: reduction.id, accepted: false })}>Отклонить уменьшение</DmButton>
      </> : null}
    </article>)}
    {mayPropose ? <>
      {data.order.items.map((item, index) => <DmField key={item.id} label={`${item.offer?.productVariant.product.canonicalName ?? `Позиция ${index + 1}`}: новое количество (сейчас ${item.acceptedQuantity})`}><DmInput inputMode="decimal" maxLength={19} disabled={busy || Boolean(item.giftForItemId && organizationId === data.order.buyerOrganizationId)} value={proposedQuantity(item)} onChange={(_, d) => setQuantities(current => ({ ...current, [item.id]: d.value.replace(",", ".") }))} /></DmField>)}
      <DmField label="Причина уменьшения заказа"><DmInput disabled={busy} value={reason} onChange={(_, d) => setReason(d.value)} /></DmField>
      {invalidQuantity && <p role="alert">Укажите количество от 0 до согласованного; покупаемые позиции — не более 100.</p>}
      <DmButton disabled={busy || invalidQuantity || !canAct("PROPOSE_PAYMENT_REDUCTION") || reason.trim().length < 3} onClick={() => void perform({ action: "PROPOSE_PAYMENT_REDUCTION", reason, items: data.order.items.map(item => ({ itemId: item.id, acceptedQuantity: proposedQuantity(item) })) })}>Предложить уменьшение</DmButton>
    </> : null}
  </Section>;
}
