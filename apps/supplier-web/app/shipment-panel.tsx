"use client";

import { LoadingState } from "@marketplace/ui/loading-state";
import type { MarketplaceApiClient, OrderDocumentResponse } from "@marketplace/api-client";
import { agreedPickupAddress, cancellationHandoffHoldKinds, cancellationHandoffHoldStatuses, orderProposalSnapshotSchema, pickupDefectWaitHoldStatuses, supplierDeliveryTrips, type OrderReturn, type OrderWorkflowResponse } from "@marketplace/schemas";
import { formatShipmentStatus } from "@marketplace/ui/format";
import {
  DmButton as Button,
  DmFeedback,
  DmField as Field,
  DmInput as Input,
  DmSelect as Select,
  StatusTag,
  PermissionFields,
  errorMessage,
  formatDate,
} from "@marketplace/ui";
import { useEffect, useState } from "react";
import { shipmentPlanning } from "./shipment-planning";
import { ShipmentWaybillPanel } from "./shipment-waybill-panel";
import styles from "./shipment-panel.module.css";

export type ShipmentRecord = {
  id: string;
  shipmentNumber: string;
  deliveryTripNumber?: 1 | 2 | null;
  resupplyDiscrepancyId?: string | null;
  resupplySourceShipmentId?: string | null;
  status: string;
  version: number;
  method: string;
  trackingNumber: string | null;
  carrierName: string | null;
  updatedAt: string;
  warehouse?: { name: string; code: string };
  items: Array<{
    id: string;
    supplierOrderItemId: string;
    quantity: string;
    deliveredQuantity: string;
    resupplyQuantity?: string;
  }>;
};

export type ShipmentOrder = {
  id: string;
  supplierOrganizationId: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  subtotalAmountMinor: string;
  currency: string;
  agreedProposalSnapshot?: unknown;
  createdAt: string;
  buyer: { displayName: string };
  items: Array<{
    id: string;
    warehouseId: string;
    warehouse?: { name: string; code: string };
    quantity: string;
    acceptedQuantity: string | null;
    paidPartQuantity?: string;
    decisionReason: string | null;
    unitPriceMinor: string;
    status: string;
    offer: { productVariant: { product: { canonicalName: string } } };
  }>;
  shipments?: ShipmentRecord[];
  documents?: OrderDocumentResponse[];
};

const nextStatus: Record<string, { status: string; label: string }> = {
  DRAFT: { status: "PLANNED", label: "Запланировать" },
  PLANNED: { status: "PACKING", label: "Начать сборку" },
  PACKING: { status: "READY", label: "Готово к отправке" },
  READY: { status: "DISPATCHED", label: "Передать перевозчику" },
  DISPATCHED: { status: "IN_TRANSIT", label: "Отметить «В пути»" },
};

function nextShipmentAction(shipment: ShipmentRecord) {
  if (shipment.deliveryTripNumber && shipment.status === "READY") return { status: "DISPATCHED", label: "Отправить выезд" };
  if (shipment.method === "PICKUP") {
    if (shipment.status === "PACKING") return { status: "READY", label: "Готово к выдаче" };
    if (shipment.status === "READY") return { status: "DISPATCHED", label: "Выдать заказ" };
    if (shipment.status === "DISPATCHED") return undefined;
  }
  return nextStatus[shipment.status];
}

function tone(status: string): "success" | "warning" | "danger" | "info" | "neutral" {
  if (["READY", "DELIVERED"].includes(status)) return "success";
  if (["FAILED", "CANCELLED", "RETURNED"].includes(status)) return "danger";
  if (["DRAFT", "PLANNED", "PACKING"].includes(status)) return "warning";
  return "info";
}

export function ShipmentPanel({
  order,
  api,
  onChanged,
  returns,
  pickupDefectWait,
}: {
  order: ShipmentOrder;
  api: MarketplaceApiClient;
  onChanged: () => Promise<void>;
  returns?: OrderReturn[];
  pickupDefectWait?: OrderWorkflowResponse["pickupDefectWait"];
}) {
  const shipments = order.shipments ?? [];
  const handoffHold = returns?.find(value => cancellationHandoffHoldKinds.includes(value.kind) && cancellationHandoffHoldStatuses.includes(value.status));
  const waitingForPickup = Boolean(pickupDefectWait && pickupDefectWaitHoldStatuses.includes(pickupDefectWait.status));
  const handoffHeld = Boolean(handoffHold) || waitingForPickup;
  const pickupAddress = agreedPickupAddress(order.agreedProposalSnapshot);
  const [selectedWarehouseId, setWarehouseId] = useState("");
  const legacy = shipmentPlanning(order, selectedWarehouseId);
  const snapshot = orderProposalSnapshotSchema.safeParse(order.agreedProposalSnapshot);
  const trips = snapshot.success ? supplierDeliveryTrips(snapshot.data) : [];
  const nextTrip = trips.find(trip => !shipments.some(shipment => shipment.deliveryTripNumber === trip.number && shipment.status !== "CANCELLED"));
  const canCreateTrip = nextTrip && !["CANCELLED", "REJECTED", "DELIVERED", "RETURN_DISPUTE"].includes(order.status) &&
    (nextTrip.number === 1 || shipments.some(shipment => shipment.deliveryTripNumber === 1 && ["DISPATCHED", "IN_TRANSIT", "PARTIALLY_DELIVERED", "DELIVERED", "FAILED"].includes(shipment.status))) &&
    (order.paymentStatus === "PAID" || (order.paymentStatus === "UNPAID" && trips.length === 2 && nextTrip.number === 1 && nextTrip.items.every(line => legacy.remainingItems.some(row => row.item.id === line.itemId && row.quantity >= Number(line.quantity)))));
  const trip = canCreateTrip ? nextTrip : undefined;
  const warehouseId = trips.length ? trip?.items[0]?.warehouseId ?? "" : legacy.warehouseId;
  const remainingItems = trips.length ? (trip?.items ?? []).flatMap(line => {
    const item = order.items.find(candidate => candidate.id === line.itemId);
    return item ? [{ item, quantity: Number(line.quantity) }] : [];
  }) : legacy.remainingItems;
  useEffect(() => { setWarehouseId(warehouseId); }, [warehouseId]);
  const [recipientName, setRecipientName] = useState(order.buyer.displayName);
  const [recipientAddress, setRecipientAddress] = useState("");
  const [carrierName, setCarrierName] = useState("");
  const [trackingByShipment, setTrackingByShipment] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const createShipment = async () => {
    if (!recipientName.trim() || !warehouseId || remainingItems.length === 0) return;
    setBusy("create");
    setError(null);
    setSuccess(null);
    try {
      await api.createShipment(order.id, {
        warehouseId,
        method: trip ? "SUPPLIER_CITY" : pickupAddress ? "PICKUP" : "CARRIER",
        deliveryTripNumber: trip?.number,
        recipientName: recipientName.trim(),
        destinationAddress: !pickupAddress && recipientAddress.trim() ? { line1: recipientAddress.trim() } : null,
        carrierName: pickupAddress ? null : carrierName.trim() || null,
        items: remainingItems.map(({ item, quantity }) => ({ supplierOrderItemId: item.id, quantity })),
        fulfillmentSteps: [],
      });
      await onChanged();
      setSuccess("Отгрузка создана. Запланируйте её и обновляйте статус по факту.");
    } catch (cause) {
      setError(errorMessage(cause));
      await onChanged();
    } finally {
      setBusy(null);
    }
  };

  const transition = async (shipment: ShipmentRecord) => {
    const action = nextShipmentAction(shipment);
    if (!action) return;
    if (action.status === "DISPATCHED" && handoffHeld) return;
    const trackingNumber = (trackingByShipment[shipment.id] ?? shipment.trackingNumber ?? "").trim();
    if (action.status === "DISPATCHED" && shipment.method === "CARRIER" && !trackingNumber) {
      setError("Перед отправкой через перевозчика укажите трек-номер.");
      return;
    }
    setBusy(`transition:${shipment.id}`);
    setError(null);
    setSuccess(null);
    try {
      await api.transitionShipment(shipment.id, {
        version: shipment.version,
        status: action.status as "PLANNED" | "PACKING" | "READY" | "DISPATCHED" | "IN_TRANSIT",
        trackingNumber: trackingNumber || undefined,
        carrierName: shipment.method === "PICKUP" ? undefined : carrierName.trim() || shipment.carrierName || undefined,
      });
      await onChanged();
      setSuccess(`Статус отгрузки обновлён: ${formatShipmentStatus(shipment.method, action.status)}.`);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className={styles.panel} aria-label={`Отгрузки заказа ${order.orderNumber}`}>
      <header className={styles.header}>
        <div><strong>Отгрузки</strong></div>
        <span>{shipments.length}</span>
      </header>
      {error ? <DmFeedback tone="danger" title="Отгрузка не обновлена" description={error} alert /> : null}
      {success ? <DmFeedback tone="success" title="Отгрузка обновлена" description={success} /> : null}
      {waitingForPickup ? <p className={styles.notice}>{pickupDefectWait?.replacement
        ? "Выдача приостановлена. Проверьте предложение по замене во вкладке «Возвраты»."
        : "Выдача приостановлена. Проверьте согласование срока и наличие товара во вкладке «Возвраты»."}</p> : null}
      {handoffHold ? <p className={styles.notice}>{handoffHold.kind === "PICKUP_DEFECT"
        ? "Выдача из-за брака приостановлена. Проверьте предложение во вкладке «Возвраты»."
        : handoffHold.status === "WITHDRAWAL_REQUESTED"
        ? "Клиника отозвала запрос. Подтвердите прежние условия выдачи во вкладке «Возвраты»."
        : "Передача приостановлена. Рассмотрите заявку клиники во вкладке «Возвраты»."}</p> : null}
      {shipments.length ? (
        <div className={styles.list}>
          {shipments.map((shipment) => {
            const platforma = shipment.method === "MARKETPLACE_LOGISTICS" && shipment.deliveryTripNumber && snapshot.success && snapshot.data.platformaTariff;
            const action = platforma || shipment.items.some(item => Number(item.resupplyQuantity ?? 0) > 0) ? undefined : nextShipmentAction(shipment);
            const needsTracking = action?.status === "DISPATCHED" && shipment.method === "CARRIER";
            const pickup = shipment.method === "PICKUP";
            return (
              <article className={styles.shipment} key={shipment.id} id={`shipment-${shipment.id}`} tabIndex={-1}>
                <div className={styles.shipmentMain}>
                  <div><strong>{shipment.shipmentNumber}</strong><p>{shipment.warehouse?.name ?? "Склад"} · обновлено {formatDate(shipment.updatedAt, true)}</p></div>
                  <StatusTag tone={tone(shipment.status)}>{formatShipmentStatus(shipment.method, shipment.status)}</StatusTag>
                </div>
                {shipment.deliveryTripNumber ? <p>Выезд {shipment.deliveryTripNumber} · {platforma ? "доставка Platforma" : "доставка поставщика"}</p> : pickup ? <p>Самовывоз{pickupAddress ? ` · ${pickupAddress}` : ""}</p> : <p>{shipment.carrierName || "Перевозчик не указан"}{shipment.trackingNumber ? ` · трек ${shipment.trackingNumber}` : ""}</p>}
                {shipment.resupplyDiscrepancyId ? <p>Допоставка по расхождению, без нового счёта. Исходная партия: {shipments.find(row => row.id === shipment.resupplySourceShipmentId)?.shipmentNumber ?? "связана с заявлением"}. Документы не закрыты.</p> : null}
                {shipment.items.some(item => Number(item.resupplyQuantity ?? 0) > 0) ? <p>Исходная приёмка сохранена с недостачей. Недостающий товар передан в допоставку.</p> : null}
                {shipment.resupplyDiscrepancyId ? shipment.items.map(item => <p key={item.id}>Допоставка: {item.quantity}, принято клиникой: {item.deliveredQuantity}.</p>) : null}
                {needsTracking ? (
                  <Field label={`Трек-номер: ${shipment.shipmentNumber}`}>
                    <Input value={trackingByShipment[shipment.id] ?? shipment.trackingNumber ?? ""} onChange={(_, data) => setTrackingByShipment((value) => ({ ...value, [shipment.id]: data.value }))} />
                  </Field>
                ) : null}
                {action ? (
                  <Button appearance="primary" disabled={busy !== null || (action.status === "DISPATCHED" && handoffHeld)} onClick={() => void transition(shipment)}>
                    {busy === `transition:${shipment.id}` ? "Сохраняем…" : action.label}
                  </Button>
                ) : null}
                {!shipment.resupplyDiscrepancyId ? <PermissionFields required={["document.issue"]}><ShipmentWaybillPanel key={shipment.id} api={api} orderId={order.id} shipmentId={shipment.id} shipmentVersion={shipment.version} busy={busy !== null} /></PermissionFields> : null}
              </article>
            );
          })}
        </div>
      ) : <p className={styles.empty}>Отгрузка ещё не создана.</p>}
      {order.status === "CANCELLED" ? (
        <p className={styles.notice}>Заказ отменён. Выдача и отправка недоступны.</p>
      ) : snapshot.success && snapshot.data.platformaTariff ? (
        <p className={styles.notice}>Заявки создаются после оплаты товаров и доставки готовой партии.</p>
      ) : remainingItems.length ? (
        <div className={styles.form}>
          {trip ? <p>Выезд {trip.number} · {remainingItems[0]?.item.warehouse?.name ?? "Согласованный склад"}</p> : <Field label="Склад"><Select value={warehouseId} disabled={busy !== null} onChange={(_, data) => setWarehouseId(data.value)}>{legacy.warehouses.map(([id, warehouse]) => <option value={id} key={id}>{warehouse?.name ?? `Склад ${id.slice(0, 8)}`}</option>)}</Select></Field>}
          <Field label="Получатель"><Input value={recipientName} onChange={(_, data) => setRecipientName(data.value)} /></Field>
          {trip ? <p>{trip.destination} · {formatDate(trip.readyAt, true)}</p> : pickupAddress ? <p>Самовывоз · {pickupAddress}</p> : <>
            <Field label="Адрес доставки"><Input value={recipientAddress} onChange={(_, data) => setRecipientAddress(data.value)} /></Field>
            <Field label="Перевозчик (необязательно)"><Input value={carrierName} onChange={(_, data) => setCarrierName(data.value)} /></Field>
          </>}
          <ul>{remainingItems.map(({item, quantity}) => <li key={item.id}>{item.offer.productVariant.product.canonicalName} · к отгрузке {quantity}</li>)}</ul>
          <Button appearance="primary" disabled={busy !== null || !recipientName.trim()} onClick={() => void createShipment()}>{busy === "create" ? <LoadingState presentation="inline" label="Создаём отгрузку…" /> : "Создать отгрузку"}</Button>
        </div>
      ) : <p className={styles.notice}>{order.paymentStatus === "PAID" ? "Все подтверждённые позиции распределены по отгрузкам." : "Нет согласованного оплаченного количества для новой отгрузки."}</p>}
    </section>
  );
}
