"use client";
import { parseFulfillmentQuantity } from "@marketplace/schemas";
import { useState, type ReactNode } from "react";
import type { OrderWorkflowResponse } from "@marketplace/schemas";
import { DmButton } from "./actions";
import { DmField, DmInput } from "./controls";
import { Section } from "./primitives";
import { formatShipmentStatus } from "./format";
type Shipment = NonNullable<OrderWorkflowResponse["order"]["shipments"]>[number];
type Items = { shipmentItemId: string; deliveredQuantity: string }[];
export function OrderShipmentReceipts({ shipments, platformaDelivery, busy, onReceive, renderWaybill }: { shipments: Shipment[]; platformaDelivery?: OrderWorkflowResponse["platformaDelivery"]; busy: boolean; onReceive: (shipmentId: string, items: Items) => Promise<void>; renderWaybill?: (shipment: Shipment) => ReactNode }) {
  return <Section title="Поставки и получение">{shipments.length ? shipments.map(shipment => <article key={shipment.id} id={`shipment-${shipment.id}`} tabIndex={-1}>
    <h3>{shipment.deliveryTripNumber ? `Выезд ${shipment.deliveryTripNumber}` : shipment.shipmentNumber}</h3>
    {shipment.resupplyDiscrepancyId ? <p>Допоставка по расхождению. Новая оплата не требуется; документальное урегулирование ещё не завершено.</p> : null}
    <p>{shipment.method === "PICKUP" ? `Самовывоз · ${formatShipmentStatus(shipment.method, shipment.status)}`
      : `${formatShipmentStatus(shipment.method, shipment.status)} · ${shipment.carrierName ?? "Перевозчик не указан"} · Трек: ${shipment.trackingNumber ?? "ещё не присвоен"}`}</p>
    {shipment.items.some(item => Number(item.resupplyQuantity ?? 0) > 0) ? <><p>Исходная приёмка сохранена. Недостающее количество передано в связанную допоставку; подтвердите получение в ней.</p>
      {shipment.items.map((item, index) => <p key={item.id}>Позиция {index + 1}: отправлено {item.quantity}, принято {item.deliveredQuantity}, в допоставке {item.resupplyQuantity ?? "0"}.</p>)}</>
      : ["DISPATCHED", "IN_TRANSIT", "PARTIALLY_DELIVERED"].includes(shipment.status) ? (
        platformaDelivery?.trips.some(trip => trip.carrierRequest === shipment.shipmentNumber && trip.carrierStatus !== "HANDED_OVER")
          ? <p>Ожидаем подтверждения вручения перевозчиком.</p>
          : <ReceiptForm shipment={shipment} busy={busy} onReceive={items => onReceive(shipment.id, items)} />)
        : shipment.resupplyDiscrepancyId ? <p>Получено по допоставке: {shipment.items.map(item => item.deliveredQuantity).join(", ")}.</p>
          : shipment.deliveryTripNumber && shipment.status === "DELIVERED" ? <p>Количество полученных единиц: {shipment.items.map(item => item.deliveredQuantity).join(", ")}.</p> : null}
    {renderWaybill?.(shipment)}
  </article>) : <p>Поставщик ещё не создал поставку.</p>}</Section>;
}
function ReceiptForm({ shipment, busy, onReceive }: { shipment: Shipment; busy: boolean; onReceive: (items: Items) => Promise<void> }) {
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const invalid = (item: Shipment["items"][number]) => {
    const n = parseFulfillmentQuantity(quantities[item.id] ?? item.deliveredQuantity, item.quantity);
    return n === null || n < Number(item.deliveredQuantity) || n > Number(item.quantity);
  };
  return <div><p>Укажите общее количество полученных упаковок, включая ранее принятые. Неполученные позиции оставьте без изменений.</p>{shipment.items.map((item, index) => <DmField key={item.id} validationState={invalid(item) ? "error" : "none"} validationMessage={invalid(item) ? "Количество от ранее принятого до отправленного, включая подарок по акции." : undefined} label={`Позиция ${index + 1}: отправлено ${item.quantity}, ранее получено ${item.deliveredQuantity}`}><DmInput disabled={busy} inputMode="decimal" maxLength={19} value={quantities[item.id] ?? item.deliveredQuantity} onChange={(_, d) => setQuantities(current => ({ ...current, [item.id]: d.value.replace(",", ".") }))} /></DmField>)}<DmButton appearance="primary" disabled={busy || shipment.items.some(invalid)} onClick={() => void onReceive(shipment.items.map(item => ({ shipmentItemId: item.id, deliveredQuantity: quantities[item.id] ?? item.deliveredQuantity })))}>Подтвердить получение</DmButton></div>;
}
