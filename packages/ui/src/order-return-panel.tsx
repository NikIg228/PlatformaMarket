"use client";
import { closedReturnStatuses, parseFulfillmentQuantity, pickupDefectWaitHoldStatuses } from "@marketplace/schemas";
import { DmSelect, DmFileInput, DmCheckbox } from "./controls";
import { useId, useRef, useState } from "react";
import type { OrderReturn, OrderWorkflowResponse, UploadDocumentInput } from "@marketplace/schemas";
import type { WorkflowAction } from "./order-workflow-command";
import { DmButton, DmDisclosureSummary } from "./actions";
import { DmFeedback, Section } from "./primitives";
import { DmField, DmInput } from "./controls";
import { formatMoney } from "./money";
import { documentUploadFileError } from "./document-upload-model";
import { formatPickupReadyAt } from "./order-presentation";
import { PickupReplacementCard, PickupReplacementForm, type ReplacementOfferLookup } from "./order-pickup-replacement";

type Props = { data: OrderWorkflowResponse; organizationId: string; busy: boolean; canAct: (action: WorkflowAction["action"]) => boolean;
  perform: (action: WorkflowAction) => Promise<void>; download: (id: string) => Promise<void>;
  api: { uploadDocument: (input: UploadDocumentInput) => Promise<{ id: string }>; workspaceOffers?: ReplacementOfferLookup } };
const statusLabels: Record<OrderReturn["status"], string> = { REQUESTED: "Ожидает решения поставщика",
  WITHDRAWAL_REQUESTED: "Клиника отозвала запрос. Выдача приостановлена до подтверждения поставщика.",
  WITHDRAWN: "Запрос отозван. Поставщик подтвердил выдачу по прежним условиям.",
  DEFECT_PROPOSAL_DECLINED: "Клиника отклонила предложение. Выдача остаётся приостановленной.",
  REJECTED: "Отклонён", AGREED: "Согласован", GOODS_SENT: "Товар отправлен обратно", GOODS_RECEIVED: "Поставщик получил товар", REFUND_SENT: "Деньги отправлены — ожидается подтверждение клиники", REFUND_RECEIVED: "Клиника подтвердила получение денег" };
const kindLabels = { CANCELLATION: "Отмена после оплаты", PARTIAL_CANCELLATION: "Частичная отмена до выдачи",
  PICKUP_DEFECT: "Уменьшение заказа из-за брака", GOODS: "Возврат товара", OVERPAYMENT: "Возврат переплаты", UNALLOCATED_TRANSFER: "Возврат нераспределённого перевода" };
const requestKinds = ["CANCELLATION", "PARTIAL_CANCELLATION", "GOODS", "OVERPAYMENT"] as const;
const requestHints = {
  CANCELLATION: "До отправки поставщик должен подтвердить остановку всего заказа. После отправки выберите возврат товара.",
  PARTIAL_CANCELLATION: "Укажите количество для отмены. Поставщик согласует возврат денег, затем выдаст оставшийся товар.",
  GOODS: "Укажите количество и состояние возвращаемых позиций. Поставщик согласует эти сведения и сумму по ценам заказа.",
  OVERPAYMENT: "Сумма определяется остатком подтверждённой переплаты с учётом предыдущих возвратов.",
};

export function OrderReturnPanel(props: Props) {
  const { data, organizationId, busy, canAct, perform } = props;
  const buyer = organizationId === data.order.buyerOrganizationId;
  const supplier = organizationId === data.order.supplierOrganizationId;
  const [kind, setKind] = useState<typeof requestKinds[number]>("CANCELLATION");
  const [reason, setReason] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [conditions, setConditions] = useState<Record<string, string>>({});
  const kindId = useId();
  const open = data.returns?.some(value => !closedReturnStatuses.includes(value.status));
  const wait = data.pickupDefectWait;
  const waitHoldsPickup = wait && pickupDefectWaitHoldStatuses.includes(wait.status);
  const expiredReplacement = supplier && data.canRequestPartialCancellation && !open && wait?.status === "EXPIRED" && wait.replacement ? wait : null;
  const partial = kind === "PARTIAL_CANCELLATION";
  const needsLines = partial || kind === "GOODS";
  const requestItems = needsLines ? data.order.items.flatMap(item => {
    const quantity = quantities[item.id]?.trim().replace(",", ".");
    if (!quantity || quantity === "0") return [];
    return [{ orderItemId: item.id, quantity, condition: partial ? "Товар не выдан" : conditions[item.id] ?? "", limit: item.acceptedQuantity ?? "0" }];
  }) : [];
  const invalidLines = needsLines && (!requestItems.length || requestItems.some(item => parseFulfillmentQuantity(item.quantity, item.limit, false) === null || Number(item.quantity) > Number(item.limit) || item.condition.trim().length < 3));
  const partialUnavailable = partial && !data.canRequestPartialCancellation;
  const availableKinds = requestKinds.filter(key => key !== "PARTIAL_CANCELLATION" || data.canRequestPartialCancellation || partial);
  return <Section title="Отмена и возвраты">
    {data.correctionPending
      ? <p role="status">Идёт проверка перевода. Отмена и возврат приостановлены до решения по оплате.</p>
      : <p>Деньги возвращает поставщик. Получение подтверждает клиника.</p>}
    {wait?.replacement ? <PickupReplacementCard {...props} proposal={{ ...wait, replacement: wait.replacement }}
      canDecide={buyer && canAct("DECIDE_PICKUP_DEFECT_REPLACEMENT")} /> : wait ? <PickupDefectWaitCard {...props} wait={wait} /> : null}
    {expiredReplacement && props.api.workspaceOffers && canAct("PROPOSE_PICKUP_DEFECT_REPLACEMENT") ? (
      <details>
        <DmDisclosureSummary>Подготовить новое предложение</DmDisclosureSummary>
        <div style={{ display: "grid", gap: "var(--dm-space-3)" }}>
          <PickupReplacementForm data={data} busy={busy} perform={perform} lookup={query => props.api.workspaceOffers!(query)} retryItemId={expiredReplacement.orderItemId} />
        </div>
      </details>
    ) : null}
    {expiredReplacement && canAct("PROPOSE_PICKUP_DEFECT_REDUCTION") ?
      <ExpiredReplacementReduction proposal={expiredReplacement} busy={busy} perform={perform} /> : null}
    {data.returns?.length ? data.returns.map(value => <ReturnCard key={value.id} {...props} value={value} />) : <p>Обращений по возврату пока нет.</p>}
    {supplier && !data.correctionPending && !open && !waitHoldsPickup && data.canRequestPartialCancellation && canAct("PROPOSE_PICKUP_DEFECT_REDUCTION") ?
      <PickupDefectProposal data={data} busy={busy} perform={perform}
        api={props.api} allowReplacement={canAct("PROPOSE_PICKUP_DEFECT_REPLACEMENT")} /> : null}
    {buyer && !data.correctionPending && !open && !waitHoldsPickup && data.paymentSummary && data.paymentSummary.confirmedAmountMinor !== "0" && data.paymentStatus !== "REFUNDED" ? <div style={{ display: "grid", gap: "var(--dm-space-3)" }}>
      <DmField label={{ htmlFor: kindId, children: "Причина обращения" }}><DmSelect id={kindId} disabled={busy} value={kind} onChange={event => setKind(event.target.value as typeof kind)}>{availableKinds.map(key => <option key={key} value={key}>{kindLabels[key]}</option>)}</DmSelect></DmField>
      <p>{partialUnavailable ? "Условия заказа изменились. Выберите другое обращение." : requestHints[kind]}</p>
      {needsLines ? data.order.items.map((item, index) => <div key={item.id}><p>{item.offer?.productVariant.product.canonicalName ?? `Позиция ${index + 1}`} · согласовано {item.acceptedQuantity}</p>
        <DmField label={`Количество ${partial ? "для отмены" : "возврата"}, позиция ${index + 1}`}><DmInput disabled={busy || partialUnavailable} inputMode="decimal" maxLength={19} value={quantities[item.id] ?? ""} onChange={(_, value) => setQuantities(current => ({ ...current, [item.id]: value.value }))} /></DmField>
        {!partial ? <DmField label={`Состояние товара, позиция ${index + 1}`}><DmInput disabled={busy} value={conditions[item.id] ?? ""} onChange={(_, value) => setConditions(current => ({ ...current, [item.id]: value.value }))} /></DmField> : null}
      </div>) : null}
      <DmField label="Причина и комментарий к возврату"><DmInput disabled={busy} value={reason} onChange={(_, value) => setReason(value.value)} /></DmField>
      {invalidLines ? <p>{partial ? "Укажите количество больше 0 в пределах согласованного остатка по позиции." : "Для каждой выбранной позиции укажите количество больше 0, не более согласованного, и состояние товара (не менее 3 символов)."}</p> : null}
      <DmButton appearance="primary" disabled={busy || !canAct("REQUEST_RETURN") || reason.trim().length < 3 || invalidLines || partialUnavailable}
        onClick={() => void perform({ action: "REQUEST_RETURN", kind, reason, items: requestItems.map(({ orderItemId, quantity, condition }) => ({ orderItemId, quantity, condition })) })}>{partial ? "Запросить частичную отмену" : "Отправить заявку на возврат"}</DmButton>
    </div> : null}
  </Section>;
}

function ExpiredReplacementReduction({ proposal, busy, perform }: Pick<Props, "busy" | "perform"> & {
  proposal: NonNullable<OrderWorkflowResponse["pickupDefectWait"]>;
}) {
  const [reason, setReason] = useState("");
  return <details>
    <DmDisclosureSummary>Предложить убрать бракованную единицу</DmDisclosureSummary>
    <div style={{ display: "grid", gap: "var(--dm-space-3)" }}>
      <p>{proposal.replacement?.originalName}, {proposal.quantity} ед. Клиника увидит новую сумму заказа и сумму возврата до согласия.</p>
      <DmField label="Причина уменьшения заказа">
        <DmInput value={reason} disabled={busy} maxLength={2000} onChange={(_, field) => setReason(field.value)} />
      </DmField>
      <DmButton disabled={busy || reason.trim().length < 3} onClick={() => void perform({ action: "PROPOSE_PICKUP_DEFECT_REDUCTION", reason,
        items: [{ orderItemId: proposal.orderItemId, quantity: proposal.quantity }] })}>Отправить предложение об уменьшении</DmButton>
    </div>
  </details>;
}

function PickupDefectProposal({ data, busy, perform, api, allowReplacement }: Pick<Props, "data" | "busy" | "perform" | "api"> & { allowReplacement: boolean }) {
  const [reason, setReason] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [choice, setChoice] = useState("reduce");
  const [localReadyAt, setLocalReadyAt] = useState("");
  const modeId = useId();
  const mode = data.pickupDefectWait ? "reduce" : choice;
  const wait = mode === "wait";
  const eligible = data.order.items.filter(item => Number(item.acceptedQuantity) > 0);
  const selections = eligible.flatMap(item => {
    const quantity = quantities[item.id]?.trim().replace(",", ".");
    return quantity ? [{ orderItemId: item.id, quantity, maximum: item.acceptedQuantity ?? "0" }] : [];
  });
  const valid = selections.length > 0 && selections.every(({ quantity, maximum }) => parseFulfillmentQuantity(quantity, maximum, false) !== null);
  const readyAt = localReadyAt ? new Date(`${localReadyAt}+05:00`) : null;
  const canSend = valid && reason.trim().length >= 3 && (!wait || selections.length === 1 && readyAt && Number.isFinite(+readyAt));
  const submit = () => {
    if (wait && readyAt && selections.length === 1) {
      const [{ orderItemId, quantity }] = selections;
      void perform({ action: "PROPOSE_PICKUP_DEFECT_WAIT", reason, orderItemId, quantity, readyAt: readyAt.toISOString() });
    } else if (!wait) {
      void perform({ action: "PROPOSE_PICKUP_DEFECT_REDUCTION", reason, items: selections.map(({ orderItemId, quantity }) => ({ orderItemId, quantity })) });
    }
  };
  return <div style={{ display: "grid", gap: "var(--dm-space-3)" }}>
    <h3>Обнаружили брак до выдачи?</h3>
    {!data.pickupDefectWait ? <DmField label={{ htmlFor: modeId, children: "Что предложить клинике" }}>
      <DmSelect id={modeId} value={mode} disabled={busy} onChange={event => setChoice(event.target.value)}>
        <option value="reduce">Уменьшить заказ и вернуть разницу</option>
        <option value="wait">Подождать такой же товар</option>
        {allowReplacement && api.workspaceOffers ? <option value="replace">Предложить другой товар</option> : null}
      </DmSelect>
    </DmField> : null}
    {mode === "replace" && api.workspaceOffers ? <PickupReplacementForm data={data} busy={busy} perform={perform}
      lookup={query => api.workspaceOffers!(query)} /> : <>
    <p>{wait ? "Укажите бракованное количество по одной позиции. Цена и состав сохранятся." : "Укажите бракованное количество. Клиника проверит новый состав и сумму возврата."}</p>
    {eligible.map((item, index) => <DmField key={item.id} label={`Бракованное количество, позиция ${index + 1}`}
      hint={`${item.offer?.productVariant.product.canonicalName ?? "Товар"} · оплачено ${item.acceptedQuantity}`}>
      <DmInput inputMode="decimal" maxLength={19} disabled={busy} value={quantities[item.id] ?? ""}
        onChange={(_, field) => setQuantities(current => ({ ...current, [item.id]: field.value }))} />
    </DmField>)}
    <DmField label="Опишите брак"><DmInput disabled={busy} maxLength={2000} value={reason} onChange={(_, field) => setReason(field.value)} /></DmField>
    {wait ? <DmField label="Новые дата и время готовности" hint="Время Казахстана (UTC+5)">
      <DmInput type="datetime-local" disabled={busy} value={localReadyAt} onChange={(_, field) => setLocalReadyAt(field.value)} />
    </DmField> : null}
    <DmButton disabled={busy || !canSend} onClick={submit}>{wait ? "Предложить новый срок готовности" : "Предложить уменьшение заказа"}</DmButton>
    </>}
  </div>;
}

type PickupWait = NonNullable<OrderWorkflowResponse["pickupDefectWait"]>;
const pickupWaitLabels: Record<PickupWait["status"], string> = {
  PROPOSED: "Клиника ещё не согласовала новый срок.",
  DECLINED: "Клиника отклонила новый срок. Выдача остаётся приостановленной.",
  AWAITING_STOCK: "Срок согласован. Выдача приостановлена до закрепления годного товара.",
  STOCK_SECURED: "Годный товар закреплён. Заказ можно выдать в полном объёме.",
  EXPIRED: "Предложение истекло. Выдача приостановлена.",
  SUPERSEDED_BY_REDUCTION: "Поставщик предложил уменьшить заказ.",
};

function PickupDefectWaitCard({ wait, data, busy, canAct, perform, organizationId }: Props & { wait: PickupWait }) {
  const item = data.order.items.find(line => line.id === wait.orderItemId);
  const buyer = organizationId === data.order.buyerOrganizationId;
  const supplier = organizationId === data.order.supplierOrganizationId;
  return <article style={{ borderBottom: "1px solid var(--colorNeutralStroke2)", paddingBottom: "var(--dm-space-4)", marginBottom: "var(--dm-space-4)" }}>
    <h3>Ожидание товара из-за брака</h3>
    <p>{pickupWaitLabels[wait.status]}</p>
    <p>{wait.reason}</p>
    <p>{item?.offer?.productVariant.product.canonicalName ?? "Товар"} · {wait.status === "STOCK_SECURED"
      ? `закреплено ${wait.quantity}` : `оплачено ${item?.acceptedQuantity ?? "—"}, требуется закрепить ${wait.quantity}`}</p>
    <p>Прежний срок готовности: <time dateTime={wait.originalReadyAt}>{formatPickupReadyAt(wait.originalReadyAt)}</time></p>
    <p>{wait.acceptedAt ? "Согласованный срок готовности" : "Предложенный срок готовности"}: <time dateTime={wait.proposedReadyAt}>{formatPickupReadyAt(wait.proposedReadyAt)}</time></p>
    <p>Сумма заказа: <strong>{formatMoney(data.order.subtotalAmountMinor, data.order.currency)}</strong></p>
    {buyer && wait.status === "PROPOSED" && canAct("DECIDE_PICKUP_DEFECT_WAIT") ? <div className="dm-order-actions">
      <DmButton appearance="primary" disabled={busy} onClick={() => void perform({ action: "DECIDE_PICKUP_DEFECT_WAIT", accepted: true })}>Согласовать новый срок</DmButton>
      <DmButton disabled={busy} onClick={() => void perform({ action: "DECIDE_PICKUP_DEFECT_WAIT", accepted: false })}>Отклонить новый срок</DmButton>
    </div> : null}
    {supplier && wait.status === "AWAITING_STOCK" && canAct("SECURE_PICKUP_DEFECT_STOCK") ? <>
      <p>Подтвердите, когда годный товар есть на исходном складе.</p>
      <DmButton appearance="primary" disabled={busy} onClick={() => void perform({ action: "SECURE_PICKUP_DEFECT_STOCK" })}>Закрепить годный товар</DmButton>
    </> : null}
    {wait.status === "DECLINED" ? <p>Чтобы согласовать дальнейшие действия, обратитесь в поддержку.</p> : null}
  </article>;
}

function ReturnCard(props: Props & { value: OrderReturn }) {
  const { value, data, busy, canAct, perform, organizationId } = props;
  const buyer = organizationId === data.order.buyerOrganizationId;
  const supplier = organizationId === data.order.supplierOrganizationId;
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const upload = useRef<{ file: File; id: string } | null>(null);
  const fileId = useId();
  const lock = useRef(false);
  const hasRefundAction = supplier && value.status === (value.kind === "GOODS" ? "GOODS_RECEIVED" : "AGREED");
  const cancellation = ["CANCELLATION", "PARTIAL_CANCELLATION"].includes(value.kind);
  const defect = value.kind === "PICKUP_DEFECT";
  const defectPending = defect && value.status === "REQUESTED";
  const defectDeclined = value.status === "DEFECT_PROPOSAL_DECLINED";
  const withdrawal = value.status === "WITHDRAWAL_REQUESTED" || value.status === "WITHDRAWN";
  const awaitingCancellation = cancellation && value.status === "REQUESTED";
  const awaitingRefund = (cancellation || defect) && value.status === "AGREED";
  const refundOnReview = value.status === "REFUND_SENT" && value.refundDisputed;
  const acceptLabel = value.kind === "PARTIAL_CANCELLATION" ? "Согласовать частичную отмену и возврат"
    : value.kind === "CANCELLATION" ? "Подтвердить остановку заказа и возврат" : "Согласовать условия и сумму";
  const send = async () => {
    if (!file || busy || lock.current || !canAct("SEND_MANUAL_REFUND")) return;
    const invalid = documentUploadFileError(file);
    if (invalid || !file.name.toLowerCase().endsWith(".pdf")) { setError(invalid ?? "Выберите PDF."); return; }
    lock.current = true; setUploading(true); setError("");
    try {
      if (upload.current?.file !== file) {
        const contentBase64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(",")[1]); reader.onerror = () => reject(new Error("Не удалось прочитать файл")); reader.readAsDataURL(file); });
        const document = await props.api.uploadDocument({ ownerOrganizationId: organizationId, supplierOrderId: data.orderId, kind: "PAYMENT_PROOF", format: "PDF", title: "Подтверждение отправки возврата", documentNumber: `RETURN-${value.id}`, amountMinor: value.amountMinor, currency: value.currency, fileName: file.name, contentBase64, requiredSignatureCount: 0 });
        upload.current = { file, id: document.id };
      }
      await perform({ action: "SEND_MANUAL_REFUND", returnId: value.id, documentId: upload.current.id });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Не удалось загрузить квитанцию. Повторите отправку."); }
    finally { lock.current = false; setUploading(false); }
  };
  return <article style={{ borderBottom: "1px solid var(--colorNeutralStroke2)", paddingBottom: "var(--dm-space-4)", marginBottom: "var(--dm-space-4)" }}>
    <h3>{kindLabels[value.kind]}{withdrawal || defectPending || defectDeclined ? "" : ` · ${formatMoney(value.amountMinor, value.currency)}`}</h3>
    <p>{defectPending ? "Ожидает решения клиники. Выдача приостановлена." : awaitingRefund ? "Согласован. Ожидается отправка денег." : statusLabels[value.status]}</p><p>{value.reason}</p>
    {value.refundDueAt ? <p>Срок отправки возврата: <time dateTime={value.refundDueAt}>{formatPickupReadyAt(value.refundDueAt)}</time></p> : null}
    {value.refundEscalatedAt ? <p role="status">{value.refundSentAt ? "Квитанция зарегистрирована после срока." : "Срок отправки возврата истёк. Market получил обращение."}</p> : null}
    {refundOnReview ? <p role="status">Клиника сообщила, что деньги не поступили. Возврат на сверке у Market.</p> : null}
    {awaitingCancellation ? <p>Передача заказа приостановлена до решения поставщика.</p> : null}
    {withdrawal ? <p>Состав и оплата заказа сохранены. Возврат денег по этому запросу не требуется.</p> : null}
    {value.items.map(line => <p key={line.orderItemId}>{data.order.items.find(item => item.id === line.orderItemId)?.offer?.productVariant.product.canonicalName ?? "Товар"}: {defect
      ? `Оплачено ${line.previousQuantity}, предложено к выдаче ${line.remainingQuantity}, брак ${line.quantity}` : `${line.quantity} · ${line.condition}`}</p>)}
    {defectPending ? <>
      <p>Новый итог заказа: <strong>{formatMoney((BigInt(data.order.subtotalAmountMinor) - BigInt(value.amountMinor)).toString(), value.currency)}</strong></p>
      <p>Предложенный возврат: <strong>{formatMoney(value.amountMinor, value.currency)}</strong></p>
      {buyer && canAct("DECIDE_PICKUP_DEFECT_REDUCTION") ? <>
        <DmButton appearance="primary" disabled={busy} onClick={() => void perform({ action: "DECIDE_PICKUP_DEFECT_REDUCTION", returnId: value.id, accepted: true })}>Согласовать уменьшение и возврат</DmButton>
        <DmButton disabled={busy} onClick={() => void perform({ action: "DECIDE_PICKUP_DEFECT_REDUCTION", returnId: value.id, accepted: false })}>Отклонить уменьшение</DmButton>
      </> : null}
    </> : null}
    {defectDeclined ? <p>Состав и оплата сохранены. Обратитесь в поддержку, чтобы согласовать дальнейшие действия.</p> : null}
    {value.decisionReason ? <p>Решение поставщика: {value.decisionReason}</p> : null}
    {value.refundDocumentId ? <DmButton appearance="subtle" onClick={() => void props.download(value.refundDocumentId!)}>Скачать квитанцию возврата</DmButton> : null}
    {error ? <DmFeedback tone="danger" title="Квитанция не отправлена" description={error} /> : null}
    {buyer && value.kind === "PARTIAL_CANCELLATION" && value.status === "REQUESTED" && canAct("WITHDRAW_PARTIAL_CANCELLATION") ?
      <DmButton disabled={busy} onClick={() => void perform({ action: "WITHDRAW_PARTIAL_CANCELLATION", returnId: value.id })}>Отозвать запрос на отмену</DmButton> : null}
    {supplier && value.status === "WITHDRAWAL_REQUESTED" ? <>
      <p>Подтвердите, если сможете выдать весь товар по согласованным условиям. При расхождении обратитесь в поддержку.</p>
      <DmButton appearance="primary" disabled={busy || !canAct("CONFIRM_PICKUP_RESUMPTION")}
        onClick={() => void perform({ action: "CONFIRM_PICKUP_RESUMPTION", returnId: value.id })}>Подтвердить выдачу по прежним условиям</DmButton>
    </> : null}
    {supplier && value.status === "REQUESTED" && !defect ? <><DmField label="Комментарий к решению о возврате"><DmInput value={reason} disabled={busy} onChange={(_, field) => setReason(field.value)} /></DmField>
      <DmButton appearance="primary" disabled={busy || !canAct("DECIDE_RETURN") || reason.trim().length < 3} onClick={() => void perform({ action: "DECIDE_RETURN", returnId: value.id, accepted: true, reason })}>{acceptLabel}</DmButton>
      <DmButton disabled={busy || !canAct("DECIDE_RETURN") || reason.trim().length < 3} onClick={() => void perform({ action: "DECIDE_RETURN", returnId: value.id, accepted: false, reason })}>Отклонить заявку</DmButton></> : null}
    {buyer && value.kind === "GOODS" && value.status === "AGREED" ? <DmButton disabled={busy || !canAct("SEND_RETURN_GOODS")} onClick={() => void perform({ action: "SEND_RETURN_GOODS", returnId: value.id })}>Подтвердить отправку товара обратно</DmButton> : null}
    {supplier && value.status === "GOODS_SENT" ? <><p>Подтверждайте получение только при совпадении количества и состояния с согласованным. При расхождении обратитесь в поддержку. Товар не возвращается в продажу автоматически.</p><DmButton disabled={busy || !canAct("RECEIVE_RETURN_GOODS")} onClick={() => void perform({ action: "RECEIVE_RETURN_GOODS", returnId: value.id })}>Подтвердить получение согласованного товара</DmButton></> : null}
    {hasRefundAction ? <><DmField label={{ htmlFor: fileId, children: "Квитанция возврата, PDF до 10 МБ" }}><DmFileInput id={fileId}  accept=".pdf,application/pdf" disabled={busy || uploading} onChange={event => { setFile(event.target.files?.[0] ?? null); upload.current = null; }} /></DmField><DmButton disabled={busy || uploading || !file || !canAct("SEND_MANUAL_REFUND")} onClick={() => void send()}>Приложить квитанцию отправленного возврата</DmButton></> : null}
    {buyer && value.status === "REFUND_SENT" ? <div style={{ display: "grid", justifyItems: "start", gap: "var(--dm-space-2)" }}>
      <DmCheckbox checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} label="Деньги в указанной сумме поступили на счёт клиники" />
      <DmButton disabled={busy || !confirmed || !canAct("RECEIVE_MANUAL_REFUND")} onClick={() => void perform({ action: "RECEIVE_MANUAL_REFUND", returnId: value.id })}>Подтвердить получение возврата</DmButton>
      {!refundOnReview && canAct("REPORT_MANUAL_REFUND_NOT_RECEIVED") ?
        <DmButton disabled={busy || confirmed} onClick={() => void perform({ action: "REPORT_MANUAL_REFUND_NOT_RECEIVED", returnId: value.id })}>Деньги не поступили</DmButton> : null}
    </div> : null}
  </article>;
}
