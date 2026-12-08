"use client";
import { useCallback, useEffect, useState } from "react";
import type { ShipmentWaybillTestCommand, ShipmentWaybillView, ShipmentWaybillsResponse } from "@marketplace/schemas";
import { DmButton } from "./actions";
import { errorMessage } from "./format";
import { DmFeedback, LoadingState } from "./primitives";

export type OrderWaybillTestApi = {
  getShipmentWaybills(orderId: string, shipmentId: string): Promise<ShipmentWaybillsResponse>;
  executeTestShipmentWaybill(orderId: string, shipmentId: string, input: ShipmentWaybillTestCommand): Promise<ShipmentWaybillView>;
};

export function TestWaybillStatus({ waybill }: { waybill: ShipmentWaybillView }) {
  if (!waybill.testSigning) return null;
  return <div role="status">
    <p>Поставщик: {waybill.testSigning.supplierSigned ? "Подписал" : "Ожидается подпись"}</p>
    <p>Клиника: {waybill.testSigning.buyerSigned ? "Подписала" : "Ожидается подпись"}</p>
    <p style={{ overflowWrap: "anywhere" }}>SHA-256 PDF: <code>{waybill.checksum}</code></p>
  </div>;
}

export function OrderWaybillTestSigning({ api, orderId, shipmentId, shipmentVersion, onDownload }: {
  api: OrderWaybillTestApi; orderId: string; shipmentId: string; shipmentVersion: number;
  onDownload: (documentId: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false), [loading, setLoading] = useState(false), [busy, setBusy] = useState(false);
  const [waybill, setWaybill] = useState<ShipmentWaybillView | null>(null), [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const data = await api.getShipmentWaybills(orderId, shipmentId);
      setWaybill(data.waybills.find(row => row.status === "TEST_ORIGINAL") ?? null);
    } catch (cause) { setWaybill(null); setError(errorMessage(cause)); }
    finally { setLoading(false); }
  }, [api, orderId, shipmentId]);
  useEffect(() => { if (open) void load(); }, [open, load, shipmentVersion]);

  async function act(action: "SIGN" | "DOWNLOAD") {
    if (!waybill?.checksum || busy) return;
    setBusy(true); setError("");
    try {
      if (action === "DOWNLOAD") await onDownload(waybill.documentId);
      else setWaybill(await api.executeTestShipmentWaybill(orderId, shipmentId, {
        action, documentId: waybill.documentId, version: waybill.version, checksum: waybill.checksum,
      }));
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  return <div className="dm-stack">
    <DmButton aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? "Скрыть накладную партии" : "Накладная партии"}</DmButton>
    {open ? <>
      {loading ? <LoadingState label="Загружаем накладную…" /> : null}
      {error ? <DmFeedback presentation="inline" tone="danger" alert title="Не удалось выполнить действие" description={error} /> : null}
      {waybill ? <>
        <p><strong>Тестовая накладная {waybill.number} · R{waybill.version}</strong></p>
        <ul>{waybill.snapshot.lines.map(line => <li key={line.shipmentItemId}>{line.name} · {line.quantity} из {line.orderedQuantity} {line.unit}</li>)}</ul>
        <TestWaybillStatus waybill={waybill} />
        <DmButton disabled={busy || loading} onClick={() => void act("DOWNLOAD")}>Скачать накладную PDF</DmButton>
        {waybill.testSigning?.canSign ? <DmButton appearance="primary" disabled={busy || loading} onClick={() => void act("SIGN")}>Подписать накладную (тест)</DmButton>
          : waybill.testSigning?.supplierSigned && !waybill.testSigning.buyerSigned ? <p>Подпись клиники доступна после подтверждения получения партии и при наличии права подписи.</p> : null}
      </> : !loading && !error ? <p>Поставщик ещё не выпустил накладную по этой партии.</p> : null}
      <DmButton disabled={busy || loading} onClick={() => void load()}>Обновить накладную</DmButton>
    </> : null}
  </div>;
}
