"use client";
import { OrderPaymentChoice, type OrderPaymentApi } from "./order-payment-choice";
import { OrderWorkflowHistory } from "./OrderWorkflowHistory";
import { OrderCancellationForm } from "./OrderCancellationForm";
import { OrderTransferUpload } from "./OrderTransferUpload";

import { OrderDiscrepancyPanel } from "./order-discrepancy-panel";
import { OrderShipmentReceipts } from "./order-shipment-receipt";
import { OrderWaybillTestSigning, type OrderWaybillTestApi } from "./order-waybill-test-signing";
import { OrderPaidPartsPanel } from "./order-paid-parts-panel";
import { SupplierDeliveryPlan } from "./supplier-delivery-plan";
import { PlatformaDeliveryPanel } from "./platforma-delivery-panel";
import { OrderWorkflowFeedback } from "./order-workflow-feedback";
import type { OrderDiscrepancyApi } from "./order-discrepancy-resource";
import { DmTabList } from "./controls";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  OrderWorkflowCommand,
  OrderWorkflowResponse,
  OrderWorkflowResult,
  UploadDocumentInput,
} from "@marketplace/schemas";
import { Tab } from "@fluentui/react-components";
import {
  OrderDetailOverview,
  OrderDetailItems,
  OrderDetailDocuments,
} from "./order-detail-overview";
import {
  OrderInvoicePanel,
  OrderInvoiceHistory,
  useOrderInvoices,
  type OrderInvoiceApi,
} from "./order-invoice-panel";
import { OrderSupplierContacts } from "./order-supplier-contacts";
import type { ReplacementOfferLookup } from "./order-pickup-replacement";
import { orderItemCount, orderOverview, type OrderDetailTab } from "./order-presentation";
import { documentUploadFileError } from "./document-upload-model";
import { DmButton, DmDisclosureSummary } from "./actions";
import { DmFeedback, LoadingState, Section } from "./primitives";
import { formatDate, errorMessage as describeError } from "./format";
import { formatMoney } from "./money";
import { TransferCorrections } from "./transfer-corrections";
import { usePermissions } from "./permissions";
import {
  WorkflowCommandTracker,
  type WorkflowAction as Action,
} from "./order-workflow-command";
import { moneyInputValue, parseMoneyInput } from "./money";
import {
  PaymentSummaryPanel,
  LateTransferActions,
  TransferReviewPanel,
  PaymentReductionPanel,
} from "./manual-payment-panels";
import type { PaymentPolicyApi } from "./supplier-payment-policy-panel";
const SupplierPaymentPolicyPanel = lazy(() =>
  import("./supplier-payment-policy-panel").then((module) => ({
    default: module.SupplierPaymentPolicyPanel,
  })),
);
const OrderReturnPanel = lazy(() =>
  import("./order-return-panel").then((module) => ({
    default: module.OrderReturnPanel,
  })),
);
const OrderPromotionSummary = lazy(() =>
  import("./order-promotion-summary").then((module) => ({
    default: module.OrderPromotionSummary,
  })),
);

const errorMessage = (cause: unknown, fallback: string) =>
  cause instanceof Error ? describeError(cause) : fallback;
type Api = Partial<OrderPaymentApi> & Partial<OrderDiscrepancyApi> &
  Partial<PaymentPolicyApi> &
  Partial<OrderInvoiceApi> & Partial<OrderWaybillTestApi> & {
    correctTransfer?(id: string, input: import("@marketplace/schemas").TransferCorrectionCommand): Promise<unknown>;
    getOrderWorkflow(id: string): Promise<OrderWorkflowResponse>;
    executeOrderWorkflow(
      id: string,
      input: OrderWorkflowCommand,
    ): Promise<OrderWorkflowResult>;
    uploadDocument(input: UploadDocumentInput): Promise<{ id: string }>;
    workspaceOffers?: ReplacementOfferLookup;
  };
const labels: Record<string, string> = {
  ACCEPT_COMPOSITION: "Клиника согласовала состав",
  ISSUE_INVOICE: "Поставщик выставил счёт",
  REPORT_TRANSFER: "Клиника сообщила о переводе",
  REQUEST_PAYMENT_DETAILS: "Поставщик запросил уточнение оплаты",
  CONFIRM_TRANSFER: "Поставщик подтвердил поступление",
  REQUEST_CORRECTION: "Поставщик сообщил об ошибке перевода",
  SIGN_CORRECTION: "Поставщик подписал исправление",
  REVIEW_CORRECTION: "Оператор проверил исправление",
  RESPOND_CORRECTION: "Клиника ответила на исправление",
  RESOLVE_CORRECTION: "Оператор рассмотрел спор об оплате",
  RECORD_LATE_TRANSFER: "Поставщик зафиксировал позднее поступление",
  DECLARE_LATE_REFUND: "Поставщик оформил возврат позднего перевода",
  CANCEL: "Клиника отменила неоплаченный заказ",
  RECORD_TRANSFER_CHECK:
    "Поставщик проверил перевод и назначил повторную проверку",
  OPEN_PAYMENT_DISPUTE: "Открыт спор по переводу",
  PROPOSE_PAYMENT_REDUCTION: "Предложено уменьшение заказа",
  PROPOSE_PAID_PART: "Поставщик предложил оплаченную часть",
  PAY_PLATFORM_DELIVERY: "Тестовая доставка оплачена",
  READY_PLATFORM_DELIVERY: "Поставщик подтвердил готовность партии",
  UPDATE_PLATFORMA_TEST_CARRIER: "Получен статус тестового перевозчика",
  RECONCILE_PLATFORMA_TEST_BOOKING: "Сверена заявка тестового перевозчика",
  CANCEL_PLATFORMA_DELIVERY: "Оплата тестовой доставки возвращена",
  DECIDE_PAID_PART: "Клиника рассмотрела предложенную часть",
  DECIDE_PAYMENT_REDUCTION: "Рассмотрено уменьшение заказа",
};

Object.assign(labels, {
  REQUEST_RETURN: "Клиника запросила возврат",
  DECIDE_RETURN: "Поставщик рассмотрел возврат",
  WITHDRAW_PARTIAL_CANCELLATION: "Клиника отозвала запрос на частичную отмену",
  CONFIRM_PICKUP_RESUMPTION: "Поставщик подтвердил выдачу по прежним условиям",
  PROPOSE_PICKUP_DEFECT_REDUCTION: "Поставщик предложил уменьшить заказ из-за брака",
  DECIDE_PICKUP_DEFECT_REDUCTION: "Клиника рассмотрела уменьшение заказа из-за брака",
  PROPOSE_PICKUP_DEFECT_WAIT: "Поставщик предложил новый срок готовности",
  PROPOSE_PICKUP_DEFECT_REPLACEMENT: "Поставщик предложил замену товара",
  DECIDE_PICKUP_DEFECT_REPLACEMENT: "Клиника рассмотрела замену товара",
  DECIDE_PICKUP_DEFECT_WAIT: "Клиника рассмотрела новый срок готовности",
  SECURE_PICKUP_DEFECT_STOCK: "Поставщик закрепил годный товар",
  SEND_RETURN_GOODS: "Клиника отправила товар обратно",
  RECEIVE_RETURN_GOODS: "Поставщик получил возвращённый товар",
  SEND_MANUAL_REFUND: "Поставщик сообщил об отправке денег",
  REPORT_MANUAL_REFUND_NOT_RECEIVED: "Клиника сообщила, что возврат не поступил",
  RECEIVE_MANUAL_REFUND: "Клиника подтвердила получение возврата",
  REORDER: "Создана корзина для повторной закупки",
});
type WorkflowProps = {
  paymentOnly?: boolean;
  locale?: "ru" | "kk";
  hideHeading?: boolean;
  orderId: string;
  organizationId: string;
  api: Api;
  onDownload: (id: string) => Promise<void>;
  conversation?: ReactNode;
  renderConfirmation?: (
    data: OrderWorkflowResponse,
    refresh: () => Promise<void>,
  ) => ReactNode;
  renderFulfillment?: (
    data: OrderWorkflowResponse,
    refresh: () => Promise<void>,
  ) => ReactNode;
  backHref?: string;
  backLabel?: string;
  cartHref?: string;
};
export function OrderWorkflowWorkspace(props: WorkflowProps) {
  return (
    <OrderWorkflowSession
      key={`${props.organizationId}:${props.orderId}`}
      {...props}
    />
  );
}

function OrderWorkflowSession({
  paymentOnly = false,
  locale = "ru",
  hideHeading = false,
  orderId,
  organizationId,
  api,
  onDownload,
  renderFulfillment,
  renderConfirmation,
  conversation,
  backHref = "/",
  backLabel = "В кабинет",
  cartHref = "/",
}: WorkflowProps) {
  const has = usePermissions();
  const fileInputId = useId();
  const tabId = useId();
  const [selectedTab, setSelectedTab] = useState<OrderDetailTab | null>(null);
  const canAct = (action: Action["action"]) =>
    has(
      ...(action === "PROPOSE_PICKUP_DEFECT_REPLACEMENT" ? ["order.confirm", "catalog.product.view"]
        : action === "READY_PLATFORM_DELIVERY" || action === "UPDATE_PLATFORMA_TEST_CARRIER" || action === "RECONCILE_PLATFORMA_TEST_BOOKING" ? ["shipment.manage"] : action === "SEND_MANUAL_REFUND"
        ? ["payment.transfer.confirm", "document.upload"]
        : [
            ["CONFIRM_TRANSFER", "RECORD_LATE_TRANSFER", "DECLARE_LATE_REFUND"].includes(action)
              ? "payment.transfer.confirm"
              : action === "REORDER"
                ? "order.create"
                : [
                      "ISSUE_INVOICE",
                      "PROPOSE_PAID_PART",
                      "REQUEST_PAYMENT_DETAILS",
                      "RECORD_TRANSFER_CHECK",
                      "DECIDE_RETURN",
                      "CONFIRM_PICKUP_RESUMPTION",
                      "PROPOSE_PICKUP_DEFECT_REDUCTION",
                      "PROPOSE_PICKUP_DEFECT_WAIT",
                      "SECURE_PICKUP_DEFECT_STOCK",
                      "RECEIVE_RETURN_GOODS",
                    ].includes(action) ||
                    ([
                      "OPEN_PAYMENT_DISPUTE",
                      "PROPOSE_PAYMENT_REDUCTION",
                      "DECIDE_PAYMENT_REDUCTION",
                    ].includes(action) &&
                      organizationId === data?.order.supplierOrganizationId)
                  ? "order.confirm"
                  : "order.approve",
          ]),
    );
  const [data, setData] = useState<OrderWorkflowResponse | null>(null);
  const [error, setError] = useState("");
  const invoiceResource = useOrderInvoices(api, orderId, data?.version);
  const [readError, setReadError] = useState("");
  const [notice, setNotice] = useState("");
  const [reordered, setReordered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [comment, setComment] = useState("");
  const [paidAt, setPaidAt] = useState("");
  const [transferAmount, setTransferAmount] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const proofInput = useRef<HTMLInputElement>(null);
  const [noTransfer, setNoTransfer] = useState(false);
  const working = useRef(false);
  const alive = useRef(true);
  const readSequence = useRef(0);
  const readPending = useRef<Promise<void> | null>(null);
  const pending = useRef(new WorkflowCommandTracker());
  const uploaded = useRef<{
    file: File;
    id: string;
    amountMinor: string;
    currency: string;
  } | null>(null);
  const uploadNumber = useRef("");
  const refresh = useCallback(async () => {
    if (readPending.current) await readPending.current;
    if (!alive.current) return;
    if (!navigator.onLine) {
      setReadError("Нет сети. Показаны последние полученные данные.");
      return;
    }
    const sequence = ++readSequence.current;
    const request = (async () => {
      try {
        const next = await api.getOrderWorkflow(orderId);
        if (alive.current && sequence === readSequence.current) {
          setData(next);
          setReadError("");
        }
      } catch (cause) {
        if (alive.current && sequence === readSequence.current)
          setReadError(
            errorMessage(
              cause,
              "Не удалось обновить заказ. Показаны последние полученные данные.",
            ),
          );
      }
    })();
    readPending.current = request;
    await request;
    if (readPending.current === request) readPending.current = null;
  }, [api, orderId]);
  useEffect(() => {
    alive.current = true;
    void refresh();
    const check = () => {
      if (!document.hidden && !working.current && !readPending.current)
        void refresh();
    };
    const offline = () =>
      setReadError("Нет сети. Показаны последние полученные данные.");
    const timer = setInterval(check, 5000);
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    window.addEventListener("offline", offline);
    return () => {
      alive.current = false;
      ++readSequence.current;
      clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
      window.removeEventListener("offline", offline);
    };
  }, [refresh]);
  const perform = async (action?: Action) => {
    const retained = pending.current.retained();
    const requestedAction = action ?? retained;
    if (!data || !requestedAction || working.current || !alive.current || !canAct(requestedAction.action))
      return;
    working.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api.executeOrderWorkflow(
        orderId,
        action ? pending.current.command(action, data.version) : retained!,
      );
      if (!alive.current) return;
      if (result.cartId) setReordered(true);
      if (requestedAction.action === "REPORT_TRANSFER") {
        setPaidAt("");
        setTransferAmount(null);
        setComment("");
        setFile(null);
        uploaded.current = null;
        uploadNumber.current = "";
        if (proofInput.current) proofInput.current.value = "";
      }
      pending.current.succeeded();
      setNotice("Изменение сохранено. Обе стороны увидят обновлённый статус.");
      await refresh();
    } catch (cause) {
      if (!alive.current) return;
      setError(
        errorMessage(cause, "Действие не подтверждено. Повторите запрос."),
      );
      if (pending.current.rejected(cause)) await refresh();
    } finally {
      working.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const submitTransferForm = async () => {
    if (!data || working.current) return;
    const supplier = organizationId === data.order.supplierOrganizationId;
    if (supplier && !file) return;
    const amountMinor = supplier
      ? (data.order.payableAmountMinor ?? data.order.subtotalAmountMinor)
      : parseMoneyInput(
          transferAmount ??
            moneyInputValue(
              data.paymentSummary?.remainingAmountMinor ??
                data.order.subtotalAmountMinor,
            ),
        );
    if (!amountMinor) {
      setError(
        "Укажите положительную сумму перевода с точностью до двух знаков.",
      );
      return;
    }
    if (
      (file && !has("document.upload")) ||
      !canAct(supplier ? "ISSUE_INVOICE" : "REPORT_TRANSFER")
    ) {
      setError("Действие недоступно вашей роли. Ввод сохранён.");
      return;
    }
    if (
      !supplier &&
      (!paidAt ||
        !Number.isFinite(new Date(paidAt).getTime()) ||
        !data.invoiceDocumentId)
    ) {
      setError("Укажите дату перевода и дождитесь счёта поставщика.");
      return;
    }
    const report = (documentId?: string) => perform({
      action: "REPORT_TRANSFER",
      ...(documentId ? { documentId } : {}),
      invoiceDocumentId: data.invoiceDocumentId!,
      amountMinor,
      paidAt: new Date(paidAt).toISOString(),
      comment,
    });
    if (!file) {
      await report();
      return;
    }
    const fileError = documentUploadFileError(file);
    if (fileError || !file.name.toLowerCase().endsWith(".pdf")) {
      setError(fileError ?? "Выберите файл PDF.");
      return;
    }
    working.current = true;
    setBusy(true);
    setError("");
    try {
      if (
        uploaded.current?.file !== file ||
        uploaded.current.amountMinor !== amountMinor ||
        uploaded.current.currency !== data.order.currency
      ) {
        if (uploaded.current) uploadNumber.current = "";
        if (!uploadNumber.current)
          uploadNumber.current = `ORDER-${crypto.randomUUID()}`;
        const contentBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",")[1]);
          reader.onerror = () => reject(new Error("Не удалось прочитать файл"));
          reader.readAsDataURL(file);
        });
        const doc = await api.uploadDocument({
          ownerOrganizationId: organizationId,
          supplierOrderId: orderId,
          kind: supplier ? "INVOICE" : "PAYMENT_PROOF",
          format: "PDF",
          title: supplier
            ? "Счёт на оплату заказа"
            : "Квитанция о заявленном переводе",
          documentNumber: uploadNumber.current,
          amountMinor,
          currency: data.order.currency,
          fileName: file.name,
          contentBase64,
          requiredSignatureCount: 0,
        });
        if (!alive.current) return;
        uploaded.current = {
          file,
          id: doc.id,
          amountMinor,
          currency: data.order.currency,
        };
      }
      working.current = false;
      if (supplier) await perform({ action: "ISSUE_INVOICE", documentId: uploaded.current.id });
      else await report(uploaded.current.id);
    } catch (cause) {
      if (alive.current)
        setError(
          errorMessage(
            cause,
            "Файл не отправлен. Проверьте соединение и повторите.",
          ),
        );
    } finally {
      working.current = false;
      if (alive.current) setBusy(false);
    }
  };
  if (!data)
    return (
      <>
        {readError ? (
          <DmFeedback
            tone="danger"
            title="Заказ недоступен"
            description={readError}
            action={
              <DmButton onClick={() => void refresh()}>Повторить</DmButton>
            }
          />
        ) : (
          <LoadingState label="Загружаем этапы заказа" />
        )}
      </>
    );
  const buyer = organizationId === data.order.buyerOrganizationId;
  const supplier = organizationId === data.order.supplierOrganizationId;
  const paidPartsPanel = !data.correctionPending && (buyer || supplier) ? <OrderPaidPartsPanel data={data} buyer={buyer} supplier={supplier} busy={busy} canAct={canAct} perform={perform} /> : null;
  const platformaPanel = buyer || supplier ? <PlatformaDeliveryPanel data={data} buyer={buyer} supplier={supplier} busy={busy} canAct={canAct} perform={perform} /> : null;
  const deliveryPlan = <SupplierDeliveryPlan snapshot={data.order.agreedProposalSnapshot} supplierName={data.order.supplier?.displayName}
    confirmedAmountMinor={data.paymentSummary?.confirmedAmountMinor} timezone={data.order.responseCalendar?.calendar.timezone} />;
  const cardPayment = data.paymentChannel === "CARD";
  const unpaid = data.paymentStatus === "UNPAID";
  const reserveOverdue = ["DUE", "EXPIRED"].includes(
    data.reservationState?.status ?? "",
  );
  const invoiceNeedsReview = Boolean(!cardPayment && data.manualInvoiceReservation && reserveOverdue);
  const replacementInvoice =
    !data.invoiceDocumentId &&
    data.claims.length > 0 &&
    data.claims.every((claim) => claim.status === "CONFIRMED");
  const mayInvoice =
    supplier &&
    !cardPayment &&
    !reserveOverdue &&
    (unpaid || replacementInvoice) &&
    ["CONFIRMED", "AWAITING_PAYMENT", "PAID"].includes(data.status) &&
    (!data.claims.length || replacementInvoice);
  const mayReport =
    !data.correctionPending && buyer &&
    !cardPayment &&
    (!reserveOverdue || invoiceNeedsReview) &&
    Boolean(data.invoiceDocumentId) &&
    (invoiceNeedsReview && data.status === "CANCELLED" && unpaid || [
      "AWAITING_PAYMENT",
      "PAID",
      "ASSEMBLING",
      "READY_TO_SHIP",
      "SHIPPED",
      "IN_TRANSIT",
      "PARTIALLY_FULFILLED",
      "DELIVERED",
    ].includes(data.status));
  const download = async (id: string) => {
    try {
      await onDownload(id);
    } catch (cause) {
      if (alive.current)
        setError(errorMessage(cause, "Не удалось скачать документ"));
    }
  };
  const overview = orderOverview(data, supplier);
  const activeTab = selectedTab ?? (overview.openReturn ? "returns" : overview.tab);
  const selectTab = (tab: OrderDetailTab) => {
    setSelectedTab(tab);
    requestAnimationFrame(() =>
      document.getElementById(`${tabId}-${tab}`)?.focus(),
    );
  };
  const transferForm = mayInvoice || mayReport ? (
              <details className="dm-order-disclosure" open={!mayInvoice && unpaid && !data.claims.length}>
              <DmDisclosureSummary>{mayInvoice ? "Загрузить готовый счёт" : data.claims.length ? "Сообщить ещё об одном переводе" : "Сообщить о переводе"}</DmDisclosureSummary>
              <OrderTransferUpload
                mayInvoice={mayInvoice}
                fileInputId={fileInputId}
                fileInputRef={proofInput}
                busy={busy}
                setFile={setFile}
                uploaded={uploaded}
                uploadNumber={uploadNumber}
                mayReport={mayReport}
                data={data}
                transferAmount={transferAmount}
                setTransferAmount={setTransferAmount}
                paidAt={paidAt}
                setPaidAt={setPaidAt}
                comment={comment}
                setComment={setComment}
                file={file}
                has={has}
                canAct={canAct}
                submit={submitTransferForm}
              />
              </details>
            ) : null;
  const paymentReduction = !data.correctionPending && (buyer || supplier) ? (
    <PaymentReductionPanel data={data} busy={busy} organizationId={organizationId} canAct={canAct} perform={perform} />
  ) : null;
  const paymentPolicy = supplier && has("supplier.profile.manage") && api.getSupplierPaymentPolicy && api.saveSupplierPaymentPolicy ? (
    <details className="dm-order-disclosure">
      <DmDisclosureSummary>Настройки проверки оплаты</DmDisclosureSummary>
      <Suspense fallback={null}>
        <SupplierPaymentPolicyPanel api={api as Api & PaymentPolicyApi} onSaved={refresh} />
      </Suspense>
    </details>
  ) : null;
  const corrections = api.correctTransfer && (buyer || supplier) ? <TransferCorrections
    party={supplier ? "supplier" : "buyer"} data={data} correct={(id,command)=>api.correctTransfer!(id,command)}
    upload={input=>api.uploadDocument(input)} refresh={refresh} download={download} /> : null;
  if (paymentOnly && cardPayment) return <p role="status">{overview.payment.label}</p>;
  if (paymentOnly) return <div className="dm-order-detail">
    {readError ? <DmFeedback tone="warning" title="Не удалось обновить заказ" description={readError} action={<DmButton onClick={() => void refresh()}>Повторить загрузку</DmButton>} /> : null}
    <OrderWorkflowFeedback error={error} notice={notice} busy={busy}
      recovery={pending.current.retained() !== null}
      canRecover={!!pending.current.retained() && canAct(pending.current.retained()!.action)}
      retry={() => void perform()} refresh={() => void refresh()} />
    {supplier ? <OrderInvoicePanel api={api} resource={invoiceResource} orderId={orderId} orderVersion={data.version} onConfirmed={refresh} onDownload={download} canIssue={has("order.confirm", "document.issue")} busy={busy} /> : null}
    {data.invoiceDocumentId ? <DmButton onClick={() => void download(data.invoiceDocumentId!)}>Скачать счёт на оплату</DmButton> : buyer ? <p>Поставщик ещё не выставил счёт. Он появится здесь после подтверждения.</p> : null}
    {corrections}
    {transferForm}
    <TransferReviewPanel data={data} busy={busy} supplier={supplier} party={buyer || supplier} canAct={canAct} perform={perform} download={download} />
    {data.claims.length ? <PaymentSummaryPanel data={data} compact showConfigurationWarning={false} /> : null}
    {paidPartsPanel}
    {paymentReduction}
    {paymentPolicy}
    {deliveryPlan}
    {platformaPanel}
    {invoiceNeedsReview ? <DmFeedback tone="warning" title="Сверка перевода" description="Если перевод уже отправлен, сообщите о нём. Дождитесь сверки перед любыми дальнейшими платежами." /> : reserveOverdue ? <DmFeedback tone="warning" title="Нужна проверка условий" description="Срок резерва истёк. Заказ сохранён, но перед оплатой нужно актуализировать наличие и условия." /> : null}
    {supplier && invoiceNeedsReview ? <LateTransferActions data={data} busy={busy} canAct={canAct} perform={perform} /> : null}
  </div>;
  const tabs: { value: OrderDetailTab; label: string }[] = [
    { value: "payment", label: "Оплата" },
    { value: "shipments", label: "Отгрузки" },
    { value: "documents", label: "Документы" },
    { value: "returns", label: "Возвраты" },
    { value: "history", label: "История" },
  ];
  const panel = (tab: OrderDetailTab) => ({
    id: `${tabId}-${tab}`,
    role: "tabpanel",
    "aria-labelledby": `${tabId}-tab-${tab}`,
    hidden: activeTab !== tab,
    tabIndex: -1,
    className: "dm-order-tab-panel",
  });
  return (
    <div className="dm-order-detail">
      <header className="dm-order-identity">
        <a href={backHref}>{backLabel}</a>
        <div>
          {hideHeading ? (
            <h2>Заказ № {data.order.orderNumber}</h2>
          ) : (
            <h1>Заказ № {data.order.orderNumber}</h1>
          )}
          <span>
            {supplier
              ? (data.order.buyer?.displayName ?? "Клиника")
              : (data.order.supplier?.displayName ?? "Поставщик")}
            {data.order.createdAt
              ? ` · ${formatDate(data.order.createdAt)}`
              : ""}
          </span>
          <strong className="dm-order-identity-total">
            {formatMoney(data.order.subtotalAmountMinor, data.order.currency)}
          </strong>
        </div>
      </header>
      {readError ? (
        <DmFeedback
          tone="warning"
          title="Не удалось обновить заказ"
          description={readError}
          action={
            <DmButton disabled={busy} onClick={() => void refresh()}>
              Повторить загрузку
            </DmButton>
          }
        />
      ) : null}
      <OrderWorkflowFeedback
        error={error} notice={notice} busy={busy}
        recovery={pending.current.retained() !== null}
        canRecover={!!pending.current.retained() && canAct(pending.current.retained()!.action)}
        retry={() => void perform()} refresh={() => void refresh()}
      />
      {data.correctionPending ? <DmFeedback tone="neutral" title="Оплата на повторной проверке" description="Повторно платить не нужно. Решение доступно во вкладке «Оплата»." /> : null}
      <OrderDetailOverview
        data={data}
        supplier={supplier}
        activeTab={activeTab}
        onTab={selectTab}
        confirmation={renderConfirmation?.(data, refresh)}
        conversation={conversation}
      />
      <Suspense fallback={null}>
        <OrderPromotionSummary data={data} />
      </Suspense>
      {data.reservationState?.status === "HELD_TRANSFER" ? (
        <DmFeedback
          tone="neutral"
          title="Товары зарезервированы на время проверки перевода"
          description="Поставщик проверяет поступление денег."
        />
      ) : null}
      {data.reservationState?.status === "HELD_EXTERNAL" ? (
        <DmFeedback
          tone="neutral"
          title="По заказу выполняется операция"
          description="Резерв сохранится до её завершения."
        />
      ) : null}
      {reserveOverdue ? (
        <DmFeedback
          tone="warning"
          title={
            data.reservationState?.status === "EXPIRED"
              ? "Срок резерва истёк"
              : "Срок резерва истёк, освобождение ожидается"
          }
          description="Заказ сохранён. Перед продолжением нужно проверить наличие и условия. Не переводите деньги по прежнему счёту до актуализации заказа."
        />
      ) : null}
      {data.reservationState?.status === "ACTIVE" &&
      data.reservationState.expiresAt ? (
        <p>
          Товары зарезервированы до{" "}
          {formatDate(data.reservationState.expiresAt, true)}.
        </p>
      ) : null}
      <div className="dm-order-columns">
        <div className="dm-order-main">
          <details className="dm-order-composition" open={data.status === "PARTIALLY_CONFIRMED" || data.status === "AWAITING_CONFIRMATION"}>
          <DmDisclosureSummary>Состав заказа · {orderItemCount(data.order.items.length)}</DmDisclosureSummary>
          <OrderDetailItems
            hideHeading
            data={data}
            action={
              buyer && data.status === "PARTIALLY_CONFIRMED" ? (
                <DmButton
                  appearance="primary"
                  disabled={busy || !canAct("ACCEPT_COMPOSITION")}
                  onClick={() => void perform({ action: "ACCEPT_COMPOSITION" })}
                >
                  Принять состав и сумму
                </DmButton>
              ) : undefined
            }
          />
          </details>

          <div className="dm-order-tabs">
            <DmTabList
              selectedValue={activeTab}
              onTabSelect={(_, value) =>
                setSelectedTab(value.value as OrderDetailTab)
              }
              aria-label="Подробности заказа"
            >
              {tabs.map((tab) => (
                <Tab
                  id={`${tabId}-tab-${tab.value}`}
                  key={tab.value}
                  value={tab.value}
                  aria-controls={`${tabId}-${tab.value}`}
                >
                  {tab.label}
                  {tab.value === "returns" && overview.openReturn ? " •" : ""}
                </Tab>
              ))}
            </DmTabList>
          </div>
          <div {...panel("payment")}>
            {corrections}
            {supplier && !cardPayment ? (
              <details className="dm-order-disclosure" open={mayInvoice}>
              <DmDisclosureSummary>Счёт на оплату</DmDisclosureSummary>
              <OrderInvoicePanel
                api={api}
                resource={invoiceResource}
                orderId={orderId}
                orderVersion={data.version}
                onConfirmed={refresh}
                onDownload={onDownload}
                canIssue={has("order.confirm", "document.issue")}
                busy={busy}
              />
              </details>
            ) : null}
            {!cardPayment && !mayInvoice && !mayReport && !data.claims.length && !(buyer && ["CONFIRMED", "AWAITING_PAYMENT"].includes(data.status)) ? (
              <p className="dm-order-muted">
                {overview.terminal
                  ? "Заказ закрыт. Оплата не требуется."
                  : "Доступные действия появятся после согласования состава и выставления счёта."}
              </p>
            ) : null}
            {buyer && !data.claims.length && (data.paymentChannel === "CARD" || ["CONFIRMED", "AWAITING_PAYMENT"].includes(data.status)) && api.orderPaymentOptions && api.startOrderCardPayment ? (
              activeTab === "payment" ? <OrderPaymentChoice api={api as Api & OrderPaymentApi} orderId={orderId} version={data.version} locale={locale} onStarted={refresh}>{transferForm}</OrderPaymentChoice> : null
            ) : transferForm}
            <TransferReviewPanel
              data={data}
              busy={busy}
              supplier={supplier}
              party={buyer || supplier}
              canAct={canAct}
              perform={perform}
              download={download}
            />
            {supplier && invoiceNeedsReview ? <LateTransferActions data={data} busy={busy} canAct={canAct} perform={perform} /> : null}
            {paidPartsPanel}
            {platformaPanel}
            <div className="dm-order-card dm-order-payment-summary">
              <div className="dm-order-card-heading">
                <h2>Оплата</h2>
                <span className="dm-order-payment-label" data-tone={overview.payment.tone}>{overview.payment.label}</span>
              </div>
              <PaymentSummaryPanel data={data} compact showConfigurationWarning={supplier && !overview.terminal && data.status !== "DELIVERED"} />
            </div>
            {paymentReduction}
            {paymentPolicy}
          </div>
          <div {...panel("returns")}>
            {buyer || supplier || data.returns?.length ? (
              <Suspense fallback={<LoadingState label="Загружаем возвраты" />}>
                <OrderReturnPanel
                  data={data}
                  organizationId={organizationId}
                  busy={busy}
                  canAct={canAct}
                  perform={perform}
                  download={download}
                  api={api}
                />
              </Suspense>
            ) : null}
          </div>
          <div {...panel("documents")}>
            <OrderDetailDocuments data={data} download={download} />
            <OrderInvoiceHistory
              resource={invoiceResource}
              onDownload={download}
            />
          </div>
          {buyer && ["DELIVERED", "CANCELLED"].includes(data.status) ? (
            <Section title="Повторная закупка">
              <p>
                В новой корзине проверьте актуальные цены и наличие.
              </p>
              {reordered ? (
                <a href={cartHref}>
                  Перейти в корзину
                </a>
              ) : (
                <DmButton
                  disabled={busy || !canAct("REORDER")}
                  onClick={() => void perform({ action: "REORDER" })}
                >
                  Повторить заказ
                </DmButton>
              )}
            </Section>
          ) : null}
          <div {...panel("shipments")}>
            {deliveryPlan}
            {platformaPanel}
            {data.correctionPending && supplier ? <p>Новая выдача приостановлена на время проверки оплаты.</p> : renderFulfillment?.(data, refresh)}
            {(buyer || supplier) &&
            api.getOrderDiscrepancies &&
            api.executeOrderDiscrepancy &&
            api.uploadDiscrepancyAttachment &&
            api.downloadDiscrepancyAttachment ? (
              <OrderDiscrepancyPanel
                api={api as OrderDiscrepancyApi}
                orderId={orderId}
                orderVersion={data.version}
                canUseOrder={!busy && !readError}
                events={data.events}
                onChanged={refresh}
                onDownloadOriginal={has("document.view") ? onDownload : undefined}
              />
            ) : null}
            {buyer ? (
              <OrderShipmentReceipts
                shipments={data.order.shipments ?? []}
                platformaDelivery={data.platformaDelivery}
                busy={busy || !canAct("RECEIVE_SHIPMENT")}
                onReceive={(shipmentId, items) =>
                  perform({ action: "RECEIVE_SHIPMENT", shipmentId, items })
                }
                renderWaybill={data.testWaybillSigning && has("document.view") && api.getShipmentWaybills && api.executeTestShipmentWaybill
                  ? shipment => shipment.resupplyDiscrepancyId ? null : <OrderWaybillTestSigning api={api as OrderWaybillTestApi}
                    orderId={orderId} shipmentId={shipment.id} shipmentVersion={shipment.version} onDownload={onDownload} />
                  : undefined}
              />
            ) : null}
          </div>
          <div {...panel("history")}>
            {buyer &&
            unpaid &&
            !data.claims.length &&
            [
              "AWAITING_CONFIRMATION",
              "CONFIRMED",
              "PARTIALLY_CONFIRMED",
              "AWAITING_PAYMENT",
            ].includes(data.status) ? (
              <OrderCancellationForm
                comment={comment}
                setComment={setComment}
                noTransfer={noTransfer}
                setNoTransfer={setNoTransfer}
                busy={busy}
                canAct={canAct}
                perform={perform}
              />
            ) : null}
            <OrderWorkflowHistory data={data} labels={labels} />
          </div>
        </div>
        {data.supplierContacts?.official || data.supplierContacts?.reserves.length ? <details className="dm-order-disclosure">
          <DmDisclosureSummary>Контакты поставщика</DmDisclosureSummary>
          <OrderSupplierContacts contacts={data.supplierContacts} />
        </details> : null}
      </div>
    </div>
  );
}
