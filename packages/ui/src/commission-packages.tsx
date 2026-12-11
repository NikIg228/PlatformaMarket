"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  commissionPackageQuerySchema, commissionReceiptMaxBytes, publishCommissionPackageSchema,
  type ApplyCommissionCredit, type CommissionCreditApplication, type CommissionDocumentKind,
  type CommissionPackageList, type CommissionPackageQuery, type CommissionPackageView, type CommissionSettlement,
  type CorrectCommissionPackage, type PublishCommissionPackage, type ReconcileCommissionPayment, type UploadCommissionReceipt,
} from "@marketplace/schemas";
import { DmButton } from "./actions";
import { DmField, DmFileInput, DmInput, DmSelect } from "./controls";
import { formatMoney, parseMoneyInput } from "./money";

type Download = { blob: Blob; fileName: string | null };
type CommissionApi = {
  listCommissionPackages(query: CommissionPackageQuery, operator?: boolean, signal?: AbortSignal): Promise<CommissionPackageList>;
  publishCommissionPackage(input: PublishCommissionPackage): Promise<CommissionPackageView>;
  correctCommissionPackage(id: string, input: CorrectCommissionPackage): Promise<CommissionPackageView>;
  uploadCommissionReceipt(id: string, input: UploadCommissionReceipt): Promise<CommissionPackageView>;
  reconcileCommissionPayment(id: string, input: ReconcileCommissionPayment): Promise<CommissionPackageView>;
  applyCommissionCredit(id: string, input: ApplyCommissionCredit): Promise<CommissionCreditApplication>;
  downloadCommissionDocument(id: string, kind: CommissionDocumentKind, operator?: boolean): Promise<Download>;
  downloadCommissionSettlement(id: string, operator?: boolean): Promise<Download>;
  downloadCommissionReceipt(id: string, receiptId: string, operator?: boolean): Promise<Download>;
};

const titles: Record<CommissionDocumentKind, string> = {
  INVOICE: "Счёт на оплату комиссии",
  CALCULATION: "Расчёт комиссии по заказам",
  ACT: "Акт оказанных услуг",
};
const statuses: Record<CommissionPackageView["status"], string> = {
  AWAITING_PAYMENT: "Ожидает оплаты", UNDER_REVIEW: "Квитанция на проверке", PARTIALLY_PAID: "Частично оплачен",
  PAID: "Оплачен", NO_PAYMENT_DUE: "К оплате 0 ₸", SUPERSEDED: "Заменён новой версией",
  PARTIALLY_SETTLED: "Частично погашен", SETTLED: "Счёт погашен",
};
const rowStyle = { display: "flex", flexWrap: "wrap", alignItems: "end", gap: "var(--dm-space-3)" } as const;

function SettlementDetails({ settlement, date }: { settlement: CommissionSettlement; date: Intl.DateTimeFormat }) {
  const money = (value: string | null) => value === null ? "Требуется сверка" : formatMoney(value);
  return <section aria-label="Сверка комиссии">
    <dl>
      <dt>Комиссия с учётом поздних возвратов</dt><dd>{money(settlement.accruedAfterReturnsMinor)}</dd>
      <dt>Кредитовый остаток</dt><dd>{money(settlement.returnCreditMinor)}</dd>
      {settlement.usedReturnCreditMinor !== "0" ? <>
        <dt>Использовано из кредитового остатка</dt><dd>{money(settlement.usedReturnCreditMinor)}</dd>
      </> : null}
      {settlement.unallocatedPaymentMinor !== "0" ? <>
        <dt>Нераспределённое поступление</dt><dd>{money(settlement.unallocatedPaymentMinor)}</dd>
      </> : null}
    </dl>
    {settlement.confirmedPayments.length ? <details>
      <summary>Подтверждённые поступления по счёту</summary>
      <ul>{settlement.confirmedPayments.map(payment => <li key={payment.id}>
        {date.format(new Date(payment.receivedAt))} · {money(payment.amountMinor)}
      </li>)}</ul>
    </details> : null}
    {settlement.lateReturns.length ? <details>
      <summary>Корректировки по поздним возвратам</summary>
      <ul>{settlement.lateReturns.map(entry => <li key={entry.id}>
        {entry.orderNumber} · {date.format(new Date(entry.occurredAt))} · {formatMoney(`-${entry.amountMinor}`)}
      </li>)}</ul>
    </details> : null}
  </section>;
}

export function CommissionPackages({ api, operator = false }: { api: CommissionApi; operator?: boolean }) {
  const [query, setQuery] = useState<CommissionPackageQuery>({});
  const [data, setData] = useState<CommissionPackageList | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const creditRequests = useRef(new Map<string, ApplyCommissionCredit>());
  const load = useCallback(async (filter: CommissionPackageQuery, signal?: AbortSignal) => {
    const result = await api.listCommissionPackages(filter, operator, signal);
    if (!signal?.aborted) setData(result);
  }, [api, operator]);

  useEffect(() => {
    const controller = new AbortController();
    load({}, controller.signal).catch(error => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Не удалось открыть комплекты комиссии");
    });
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    const target = window.location.hash.slice(1);
    if (target.startsWith("commission-")) document.getElementById(target)?.scrollIntoView({ block: "start" });
  }, [data]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (error) { setError(error instanceof Error ? error.message : "Не удалось выполнить действие"); }
    finally { setBusy(false); }
  }

  function operatorFilter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const filter = { supplierId: String(fields.get("supplierId") ?? "").trim(), month: String(fields.get("month") ?? "") || undefined };
    void run(async () => {
      const selected = commissionPackageQuerySchema.safeParse(filter);
      if (!selected.success) throw new Error("Укажите ID поставщика и расчётный месяц");
      if ((event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "publish") {
        const command = publishCommissionPackageSchema.safeParse(filter);
        if (!command.success) throw new Error("Для выпуска выберите расчётный месяц");
        await api.publishCommissionPackage(command.data);
      }
      await load(selected.data);
      setQuery(selected.data);
    });
  }

  async function download(file: Promise<Download>, fallbackName: string) {
    const result = await file;
    const url = URL.createObjectURL(result.blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = result.fileName ?? fallbackName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function upload(form: HTMLFormElement, id: string) {
    const file = new FormData(form).get("receipt");
    void run(async () => {
      if (!(file instanceof File) || !file.size || file.size > commissionReceiptMaxBytes)
        throw new Error("Выберите квитанцию в формате PDF размером до 2 МБ");
      const contentBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
        reader.onerror = () => reject(new Error("Не удалось прочитать квитанцию"));
        reader.readAsDataURL(file);
      });
      await api.uploadCommissionReceipt(id, { fileName: file.name, contentBase64 });
      form.reset();
      await load(query);
    });
  }

  function reconcile(form: HTMLFormElement, id: string) {
    const fields = new FormData(form);
    void run(async () => {
      const amountMinor = parseMoneyInput(String(fields.get("amount") ?? ""));
      const time = String(fields.get("receivedAt") ?? "");
      const receivedAt = new Date(`${time}+05:00`);
      if (!amountMinor || !Number.isFinite(+receivedAt)) throw new Error("Укажите сумму в тенге и дату поступления");
      await api.reconcileCommissionPayment(id, { bankReference: String(fields.get("bankReference") ?? ""), amountMinor, receivedAt: receivedAt.toISOString() });
      form.reset();
      await load(query);
    });
  }

  function applyCredit(form: HTMLFormElement, id: string) {
    const fields = new FormData(form);
    void run(async () => {
      const sourcePackageId = String(fields.get("creditSource") ?? "");
      const amountMinor = parseMoneyInput(String(fields.get("creditAmount") ?? ""));
      if (!sourcePackageId || !amountMinor) throw new Error("Выберите счёт с кредитовым остатком и укажите сумму зачёта");
      const previous = creditRequests.current.get(id);
      const command = previous?.sourcePackageId === sourcePackageId && previous.amountMinor === amountMinor
        ? previous : { sourcePackageId, amountMinor, idempotencyKey: crypto.randomUUID() };
      creditRequests.current.set(id, command);
      await api.applyCommissionCredit(id, command);
      await load(query);
      creditRequests.current.delete(id);
      form.reset();
    });
  }

  if (!data?.enabled) return error ? <p role="alert">{error}</p> : null;
  const settlementById = new Map(data.settlements.map(settlement => [settlement.packageId, settlement]));
  return <section id="commission-packages" aria-labelledby="commission-packages-heading" aria-busy={busy}>
    <h2 id="commission-packages-heading">Месячные комплекты комиссии</h2>
    <p>Тестовый режим. Реальный перевод по этим счетам недоступен.</p>
    {operator ? <form onSubmit={operatorFilter} style={rowStyle}>
      <DmField label="ID поставщика" required><DmInput name="supplierId" required /></DmField>
      <DmField label="Расчётный месяц"><DmInput type="month" name="month" /></DmField>
      <DmButton type="submit" value="find" disabled={busy}>Найти комплекты</DmButton>
      <DmButton type="submit" value="publish" appearance="primary" disabled={busy}>Выпустить комплект</DmButton>
    </form> : null}
    {error ? <p role="alert">{error}</p> : null}
    {!data.packages.length ? <p>{operator && !query.supplierId ? "Выберите поставщика." : "Комплектов за выбранный период пока нет."}</p> : null}
    {data.packages.map(item => {
      const date = new Intl.DateTimeFormat("ru-KZ", { dateStyle: "medium", timeStyle: "short", timeZone: item.timezone });
      const settlement = settlementById.get(item.id);
      const debtMinor = settlement ? settlement.debtMinor : item.outstandingMinor;
      const appliedCredit = settlement?.appliedCreditMinor ?? "0";
      const hasCreditApplication = appliedCredit !== "0" || (settlement?.usedReturnCreditMinor ?? "0") !== "0";
      const missingDocuments = (Object.keys(titles) as CommissionDocumentKind[])
        .filter(kind => !item.documents.some(document => document.kind === kind));
      const duePending = missingDocuments.length
        ? "Ожидается полный комплект документов"
        : item.noticeStatus === "FAILED" ? "Ожидается повторная отправка уведомления" : "Ожидается отправка уведомления";
      let status = statuses[item.status];
      if (appliedCredit !== "0") {
        if (debtMinor === null) status = "Требуется сверка";
        else if (debtMinor === "0") status = statuses.SETTLED;
      } else if (item.status === "PARTIALLY_PAID" && debtMinor === "0") status = "Сумма скорректирована";
      const periodStart = new Date(`${item.month}-01T00:00:00+05:00`).toISOString();
      const creditSources = operator && item.isCurrent && debtMinor !== null && debtMinor !== "0"
        ? data.packages.flatMap(source => {
          const credit = settlementById.get(source.id);
          const available = credit?.returnCreditMinor;
          if (!credit || !source.isCurrent || source.month >= item.month || !available || available === "0" ||
            credit.lateReturns.some(entry => entry.occurredAt >= periodStart)) return [];
          return [{ id: source.id, month: source.month, available }];
        }) : [];
      return <article key={item.id} id={`commission-${item.id}`} style={{ borderBlockStart: "1px solid var(--dm-border)", paddingBlock: "var(--dm-space-4)" }}>
        <h3>{item.month} · Версия {item.revision}</h3>
        {item.reason ? <p>Причина исправления: {item.reason}</p> : null}
        <p><strong>{status}</strong></p>
        <dl>
          <dt>Начислено за месяц</dt><dd>{formatMoney(item.commissionMinor)}</dd>
          <dt>Подтверждено по банку</dt><dd>{formatMoney(item.confirmedMinor)}</dd>
          {appliedCredit !== "0" ? <><dt>Зачтено из кредитового остатка</dt><dd>{formatMoney(appliedCredit)}</dd></> : null}
          <dt>Осталось оплатить</dt><dd>{debtMinor === null ? "Требуется сверка" : formatMoney(debtMinor)}</dd>
          <dt>Срок оплаты</dt><dd>{item.dueAt ? <time dateTime={item.dueAt}>{date.format(new Date(item.dueAt))}</time>
            : duePending}</dd>
        </dl>
        {missingDocuments.length ? <p role="status">Не хватает {missingDocuments.map(kind => `«${titles[kind]}»`).join(", ")}.</p> : null}
        {settlement ? <SettlementDetails settlement={settlement} date={date} /> : null}
        <div style={rowStyle}>
          {item.documents.map(file => <DmButton type="button" appearance="secondary" key={file.kind} disabled={busy}
            onClick={() => void run(() => download(api.downloadCommissionDocument(item.id, file.kind, operator), file.fileName))}>{titles[file.kind]}</DmButton>)}
          {item.isCurrent && settlement ? <DmButton type="button" appearance="secondary" disabled={busy}
            onClick={() => void run(() => download(api.downloadCommissionSettlement(item.id, operator), `settlement-${item.invoiceNumber}.xlsx`))}>Скачать сверку Excel</DmButton> : null}
        </div>
        {item.receipts.length ? <ul>{item.receipts.map(receipt => <li key={receipt.id}>
          <DmButton type="button" appearance="subtle" disabled={busy} onClick={() => void run(() => download(api.downloadCommissionReceipt(item.id, receipt.id, operator), receipt.fileName))}>{receipt.fileName}</DmButton>
        </li>)}</ul> : null}
        {!operator && item.isCurrent && debtMinor !== null && debtMinor !== "0" ? <form style={rowStyle} onSubmit={event => { event.preventDefault(); upload(event.currentTarget, item.id); }}>
          <DmField label={{ htmlFor: `commission-receipt-${item.id}`, children: "Квитанция об оплате" }} required>
            <DmFileInput id={`commission-receipt-${item.id}`} name="receipt" accept="application/pdf,.pdf" required />
          </DmField>
          <DmButton type="submit" disabled={busy}>Прикрепить квитанцию</DmButton>
        </form> : null}
        {operator && item.isCurrent && item.invoiceMinor !== "0" ? <form style={rowStyle} onSubmit={event => { event.preventDefault(); reconcile(event.currentTarget, item.id); }}>
          <DmField label="Номер операции банка" required><DmInput name="bankReference" required minLength={3} maxLength={80} /></DmField>
          <DmField label="Сумма, ₸" required><DmInput name="amount" inputMode="decimal" required /></DmField>
          <DmField label="Поступление по времени Казахстана" required><DmInput type="datetime-local" step="1" name="receivedAt" required /></DmField>
          <DmButton type="submit" disabled={busy}>Подтвердить поступление</DmButton>
        </form> : null}
        {creditSources.length ? <form style={rowStyle} onSubmit={event => { event.preventDefault(); applyCredit(event.currentTarget, item.id); }}>
          <DmField label="Счёт с кредитовым остатком" required>
            <DmSelect name="creditSource" defaultValue="" required disabled={busy}>
              <option value="">Выберите расчётный месяц</option>
              {creditSources.map(source => <option key={source.id} value={source.id}>{source.month} · {formatMoney(source.available)}</option>)}
            </DmSelect>
          </DmField>
          <DmField label="Сумма зачёта, ₸" required><DmInput name="creditAmount" inputMode="decimal" required disabled={busy} /></DmField>
          <DmButton type="submit" disabled={busy}>Зачесть кредит</DmButton>
        </form> : null}
        {operator && item.isCurrent && hasCreditApplication ? <p>Исправление комплекта после зачёта требует отдельной сверки.</p> : null}
        {operator && item.isCurrent && !hasCreditApplication ? <form style={rowStyle} onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const reason = String(new FormData(form).get("reason") ?? "");
          void run(async () => { await api.correctCommissionPackage(item.id, { expectedRevision: item.revision, reason }); form.reset(); await load(query); });
        }}>
          <DmField label="Причина исправления" required><DmInput name="reason" required minLength={3} maxLength={300} /></DmField>
          <DmButton type="submit" disabled={busy}>Выпустить исправление</DmButton>
        </form> : null}
      </article>;
    })}
    {!operator ? <DmButton type="button" appearance="subtle" disabled={busy} onClick={() => void run(() => load({}))}>Обновить комплекты</DmButton> : null}
  </section>;
}
