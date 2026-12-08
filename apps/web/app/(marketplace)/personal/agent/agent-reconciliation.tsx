"use client";

import type { MarketplaceApiClient } from "@marketplace/api-client";
import { agentReconciliationSchema, type AgentReconciliation as Draft } from "@marketplace/schemas";
import { DmButton, DmInput, DmTextarea, errorMessage, formatMoney } from "@marketplace/ui";
import { useState, type FormEvent } from "react";
import { AgentReconciliationTestSigning } from "./agent-reconciliation-test-signing";

const monthLabel = new Intl.DateTimeFormat("ru-KZ", { month: "long", year: "numeric", timeZone: "UTC" });
const dateLabel = new Intl.DateTimeFormat("ru-KZ", { dateStyle: "medium", timeZone: "UTC" });
const formatMonth = (month: string) => monthLabel.format(new Date(`${month}-01T00:00:00Z`));
const kindLabels = { RECEIPT: "Приёмка", RETURN: "Возврат", RETURN_REVIEW: "Возврат на сверке", RECEIPT_CORRECTION: "Исправление приёмки" };

export function AgentReconciliation({ api, accountId, csrfToken, refreshProgram }: {
  api: MarketplaceApiClient; accountId: string; csrfToken: () => string | null; refreshProgram: () => Promise<void>;
}) {
  const currentMonth = new Date().toISOString().slice(0, 7);
  const [month, setMonth] = useState(currentMonth);
  const [draft, setDraft] = useState<Draft>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [dispute, setDispute] = useState<{ rowId: string; reason: string }>();
  const [disputeError, setDisputeError] = useState("");

  async function load(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError("");
    setDispute(undefined);
    setDisputeError("");
    setDraft(undefined);
    try {
      setDraft(agentReconciliationSchema.parse(await api.agentReconciliation(month, accountId)));
      await refreshProgram();
    }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }

  async function save() {
    if (!draft?.canSave || pending) return;
    setPending(true);
    setError("");
    try {
      const csrf = csrfToken();
      if (!csrf) throw new Error("Войдите в личный аккаунт повторно");
      setDraft(agentReconciliationSchema.parse(await api.saveAgentReconciliation(draft.month, accountId, csrf)));
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }

  async function openDispute(event: FormEvent) {
    event.preventDefault();
    if (!draft?.savedAt || !dispute || pending) return;
    setPending(true);
    setDisputeError("");
    try {
      const csrf = csrfToken();
      if (!csrf) throw new Error("Войдите в личный аккаунт повторно");
      const result = await api.openAgentReconciliationDispute(draft.month, dispute.rowId, accountId, dispute.reason, csrf);
      setDraft(agentReconciliationSchema.parse(result));
      setDispute(undefined);
    } catch (cause) { setDisputeError(errorMessage(cause)); }
    finally { setPending(false); }
  }

  return <section aria-labelledby="agent-reconciliation-heading">
    <h2 id="agent-reconciliation-heading">Месячная сверка</h2>
    <p>Ставка не утверждена</p>
    <form onSubmit={load} style={{ display: "flex", alignItems: "end", flexWrap: "wrap", gap: "var(--dm-space-2)" }}>
      <label>Расчётный месяц <DmInput type="month" required min="2000-01" max={currentMonth} value={month}
        disabled={pending} onChange={(_, data) => setMonth(data.value)} /></label>
      <DmButton type="submit" disabled={pending}>Показать сверку</DmButton>
    </form>
    {pending ? <p role="status">Загружаем черновик</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    {draft ? <>
      <h3>{formatMonth(draft.month)}</h3>
      <p role="status">{draft.savedAt ? "Черновик сохранён" : "Предпросмотр черновика"} · UTC</p>
      {draft.savedAt ? <p role="status">Бесспорных строк: {draft.undisputedRowCount}</p> : null}
      {draft.testDeadline ? <p>Срок бесспорной части по тестовому календарю{" "}
        <time dateTime={draft.testDeadline.dueDate}>{dateLabel.format(new Date(draft.testDeadline.dueDate))}</time>
      </p> : null}
      {draft.rows.length ? <ul>{draft.rows.map(row => {
        const opened = draft.disputes.find(entry => entry.rowId === row.id);
        return <li key={row.id} style={{ marginBlockEnd: "var(--dm-space-2)" }}>
          <strong>{kindLabels[row.kind]}</strong> · <time dateTime={row.occurredAt}>{dateLabel.format(new Date(row.occurredAt))}</time>
          <div>{row.supplierName} · Заказ {row.orderNumber}</div>
          <div>Количество: {row.quantity?.replace(".", ",") ?? "нет данных"} · Товары: {formatMoney(row.goodsAmountMinor, row.currency)}</div>
          {row.receiptMonths.length ? <div>Исходная приёмка: {row.receiptMonths.map(formatMonth).join(", ")}</div> : null}
          {row.correctedReceipt ? <div>Дата ошибочной приёмки{" "}
            <time dateTime={row.correctedReceipt.occurredAt}>{dateLabel.format(new Date(row.correctedReceipt.occurredAt))}</time>
          </div> : null}
          {row.kind === "RETURN_REVIEW" ? <div>Связь с приёмкой требует проверки.</div> : null}
          {opened ? <p style={{ overflowWrap: "anywhere" }}><strong>Спор открыт</strong>. {opened.reason}</p> : null}
          {draft.savedAt && !opened && dispute?.rowId !== row.id ? <DmButton type="button" disabled={pending} onClick={() => {
            setDispute({ rowId: row.id, reason: "" });
            setDisputeError("");
          }}>Оспорить строку</DmButton> : null}
          {dispute?.rowId === row.id && !opened ? <form onSubmit={openDispute}>
            <label style={{ display: "block" }}>Причина спора
              <DmTextarea rows={2} required maxLength={1000} style={{ display: "block", width: "100%" }}
                value={dispute.reason} disabled={pending} onChange={(_, data) => setDispute({ rowId: row.id, reason: data.value })} />
            </label>
            <DmButton type="submit" appearance="primary" disabled={pending || dispute.reason.trim().length < 3}>Открыть спор</DmButton>
            <DmButton type="button" disabled={pending} onClick={() => setDispute(undefined)}>Отмена</DmButton>
            {disputeError ? <p role="alert">{disputeError}</p> : null}
          </form> : null}
        </li>;
      })}</ul> : <p>За этот месяц событий сверки нет.</p>}
      {draft.canSave ? <DmButton disabled={pending} onClick={() => void save()}>Сохранить черновик</DmButton> : null}
      {draft.testSignatureStatus !== null
        ? <AgentReconciliationTestSigning key={draft.month} api={api} accountId={accountId} month={draft.month} disabled={pending}
          csrfToken={csrfToken} serverAvailable={draft.testSignatureVerificationAvailable === true} receipt={draft.testSignatureReceipt}
          onReceipt={receipt => setDraft(current => current?.month === draft.month
            ? { ...current, testSignatureStatus: "VERIFIED", testSignatureReceipt: receipt } : current)} /> : null}
    </> : null}
  </section>;
}
