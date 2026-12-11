"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { PrepareResupplyDocumentInput, ResupplyArchiveBlocker, ResupplyDocumentsResponse, ResupplyDocumentView } from "@marketplace/schemas";
import { DmButton } from "./actions";
import { DmFeedback, DmTable, LoadingState } from "./primitives";
import { DmFormSections } from "./heading";
import { errorMessage, formatDate } from "./format";

export type ResupplyDocumentApi = {
  getResupplyDocuments(orderId: string, discrepancyId: string): Promise<ResupplyDocumentsResponse>;
  prepareResupplyDocument(orderId: string, discrepancyId: string, input: PrepareResupplyDocumentInput): Promise<ResupplyDocumentView>;
  downloadResupplyDocument(orderId: string, discrepancyId: string, documentId: string): Promise<{ fileName: string; mimeType: string; contentBase64: string }>;
  downloadResupplyArchive?(orderId: string, discrepancyId: string): Promise<{ blob: Blob; fileName: string | null }>;
};
const labels = { TRANSFER: "Документ допоставки", SETTLEMENT: "Урегулирование недостачи" };
const archiveBlockers: Record<ResupplyArchiveBlocker, string> = {
  ORIGINAL_WAYBILL: "Исходная накладная недоступна.",
  SUPPLIER_SIGNATURE: "Для исходной накладной нужна подпись поставщика.",
  RESUPPLY_PENDING: "Для архива нужна согласованная и полностью полученная допоставка.",
  RELATED_DISCREPANCY: "Требуется урегулировать отдельное заявление по допоставке.",
  TRANSFER_DRAFT: "Нужен черновик документа допоставки.",
  SETTLEMENT_DRAFT: "Нужен актуальный черновик урегулирования недостачи.",
};
export function ResupplyDocumentPanel({ api, orderId, discrepancyId, revision, onDownloadOriginal }: { api: ResupplyDocumentApi; orderId: string; discrepancyId: string; revision: number; onDownloadOriginal?: (id: string) => Promise<void> }) {
  const archiveStatusId = useId();
  const [data, setData] = useState<ResupplyDocumentsResponse | null>(null), [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [uncertain, setUncertain] = useState(false), [conflict, setConflict] = useState(false), [reviewed, setReviewed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const pending = useRef<PrepareResupplyDocumentInput | null>(null), alive = useRef(true), sequence = useRef(0), working = useRef(false);
  const load = useCallback(async () => {
    const seq = ++sequence.current; setLoading(true);
    try { const next = await api.getResupplyDocuments(orderId, discrepancyId); if (alive.current && seq === sequence.current) { setData(next); setError(""); setReviewed(true); } }
    catch (cause) { if (alive.current && seq === sequence.current) setError(errorMessage(cause)); }
    finally { if (alive.current && seq === sequence.current) setLoading(false); }
  }, [api, orderId, discrepancyId]);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; ++sequence.current; }; }, [load, revision]);
  async function prepare(kind: PrepareResupplyDocumentInput["kind"]) {
    if (!data?.resupplyVersion || working.current || conflict) return;
    working.current = true; setBusy(true); setError(""); setNotice("");
    pending.current ??= { kind, expectedOrderVersion: data.orderVersion, expectedShipmentVersion: data.shipmentVersion,
      expectedExceptionVersion: data.exceptionVersion, expectedResupplyVersion: data.resupplyVersion, idempotencyKey: crypto.randomUUID() };
    try {
      const result = await api.prepareResupplyDocument(orderId, discrepancyId, pending.current);
      pending.current = null;
      if (alive.current) { setUncertain(false); setSelected(result.documentId); setNotice("Рабочий черновик сохранён. Подписи отсутствуют."); await load(); }
    } catch (cause) {
      if (!alive.current) return;
      const status = cause && typeof cause === "object" && "status" in cause ? cause.status : null;
      const definitive = typeof status === "number" && status >= 400 && status < 500 && status !== 408;
      if (definitive) pending.current = null;
      setUncertain(!definitive); setError(errorMessage(cause));
      if (status === 409) { setConflict(true); setReviewed(false); }
    } finally { working.current = false; if (alive.current) setBusy(false); }
  }
  async function download(target: { documentId: string; original?: boolean } | "archive") {
    if (working.current) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    working.current = true; setBusy(true); setError("");
    try {
      if (target !== "archive" && target.original) { await onDownloadOriginal?.(target.documentId); return; }
      const file = target === "archive" ? await api.downloadResupplyArchive?.(orderId, discrepancyId)
        : await api.downloadResupplyDocument(orderId, discrepancyId, target.documentId);
      if (!file) return;
      const blob = "blob" in file ? file.blob : new Blob([Uint8Array.from(atob(file.contentBase64), c => c.charCodeAt(0))], { type: file.mimeType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a"); link.href = url; link.download = file.fileName ?? "resupply.zip"; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { if (alive.current) setError(errorMessage(cause)); }
    finally { working.current = false; if (alive.current) { setBusy(false); requestAnimationFrame(() => { if (alive.current && trigger?.isConnected) trigger.focus(); }); } }
  }
  const disabled = busy || loading || uncertain || conflict;
  return <section aria-label="Рабочие документы допоставки"><DmFormSections>
    <h3>Рабочие документы допоставки</h3>
    <DmFeedback presentation="note" tone="warning" title="Формы ещё не утверждены" description="Это рабочие черновики без подписей. Они доступны обеим сторонам, сохраняют историю и не закрывают расхождение. Подписание станет доступно после утверждения форм, полномочий и подключения НУЦ." />
    {loading && !data ? <LoadingState label="Загружаем рабочие документы" /> : null}
    {error ? <><DmFeedback presentation="inline" tone="danger" title="Документы не обновлены" description={error} />{!uncertain && !conflict ? <DmButton disabled={busy || loading} onClick={() => void load()}>Повторить загрузку документов</DmButton> : null}</> : null}
    {notice ? <DmFeedback presentation="toast" tone="success" title="Черновик сохранён" description={notice} /> : null}
    {uncertain ? <><p>Результат подготовки пока неизвестен. Повтор сохранит тот же запрос.</p><DmButton disabled={busy} onClick={() => pending.current && void prepare(pending.current.kind)}>Повторить подготовку черновика</DmButton></> : null}
    {conflict ? <><p>Партии или заявление изменились. Сверьте актуальные количества перед новой подготовкой.</p><DmButton disabled={loading} onClick={() => void load()}>Сверить данные документов</DmButton>{reviewed ? <DmButton onClick={() => { setConflict(false); setError(""); }}>Данные документов проверены</DmButton> : null}</> : null}
    {data ? <>
      {data.issues.length ? <p>{data.issues.join(" ")}</p> : null}
      {data.settlementIssues.length ? <p>{data.settlementIssues.join(" ")}</p> : null}
      {data.archive && api.downloadResupplyArchive ? <div>
        <div className="mp-inline-actions">
          <DmButton disabled={disabled || !data.archive.ready} aria-describedby={data.archive.ready ? undefined : archiveStatusId}
            onClick={() => void download("archive")}>Скачать архив довоза ZIP</DmButton>
        </div>
        {!data.archive.ready ? <div id={archiveStatusId} role="status">
          {data.archive.blockers?.length
            ? <ul>{data.archive.blockers.map(blocker => <li key={blocker}>{archiveBlockers[blocker]}</li>)}</ul>
            : <p>Для архива нужны исходная накладная с подписью поставщика и оба черновика после приёмки довоза.</p>}
        </div> : null}
      </div> : null}
      {data.party === "SUPPLIER" ? <div className="mp-inline-actions"><DmButton disabled={disabled || !data.canPrepare} onClick={() => void prepare("TRANSFER")}>Подготовить черновик допоставки</DmButton><DmButton disabled={disabled || !data.canPrepareSettlement} onClick={() => void prepare("SETTLEMENT")}>Подготовить черновик урегулирования</DmButton></div> : null}
      {!data.documents.length ? <p>Рабочих документов пока нет. Их подготавливает поставщик.</p> : data.documents.map(document => <article key={document.documentId}>
        <h4>{labels[document.snapshot.kind]} · редакция {document.version}</h4>
        <p>{document.status === "STALE" ? "Исторический черновик — данные изменились" : "Рабочий черновик — не подписано"} · {formatDate(document.snapshot.preparedAt, true)}</p>
        <div className="mp-inline-actions"><DmButton aria-expanded={selected === document.documentId} onClick={() => setSelected(selected === document.documentId ? null : document.documentId)}>Показать {labels[document.snapshot.kind].toLowerCase()} · редакция {document.version}</DmButton>
        <DmButton disabled={busy} onClick={() => void download({ documentId: document.documentId })}>Скачать PDF · {labels[document.snapshot.kind].toLowerCase()} · редакция {document.version}</DmButton></div>
        {selected === document.documentId ? <div>
          <p>Исходная партия: {document.snapshot.sourceShipmentNumber}. Допоставка: {document.snapshot.resupplyShipmentNumber}.</p>
          <p>{document.snapshot.sourceDocumentId ? `Исходная накладная ${document.snapshot.sourceDocumentNumber ?? ""} · версия ${document.snapshot.sourceDocumentVersion}` : "Исходная выпущенная накладная отсутствует."}</p>
          {document.snapshot.sourceDocumentId && onDownloadOriginal ? <DmButton disabled={busy} onClick={() => void download({ documentId: document.snapshot.sourceDocumentId!, original: true })}>Скачать исходную накладную PDF</DmButton> : null}
          <p>{document.snapshot.reason}</p>
          <DmTable caption="Количества рабочего документа" columns={[{ key: "name", label: "Позиция" }, { key: "original", label: "Исходно" }, { key: "received", label: "Получено исходно" }, { key: "extra", label: "Допоставка" }, { key: "extraReceived", label: "Получено по допоставке" }]}>
            {document.snapshot.lines.map(line => <tr key={line.orderItemId}><td data-label="Позиция">{line.name} · {line.uom}</td><td data-label="Исходно">{line.originalQuantity}</td><td data-label="Получено исходно">{line.originalReceivedQuantity}</td><td data-label="Допоставка">{line.resupplyQuantity}</td><td data-label="Получено по допоставке">{line.receivedQuantity}</td></tr>)}
          </DmTable><p>Подготовил(а): {document.snapshot.preparedBy.name}. Подписи отсутствуют. Сумма заказа сохраняется.</p>
        </div> : null}
      </article>)}
    </> : null}
  </DmFormSections></section>;
}
