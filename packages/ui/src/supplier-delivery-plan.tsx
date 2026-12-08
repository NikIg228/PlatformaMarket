import { orderProposalSnapshotSchema, platformaDeliveryTrips, supplierDeliveryTrips } from "@marketplace/schemas";
import { formatMoney } from "./money";
import { Section } from "./primitives";

export function SupplierDeliveryPlan({ snapshot, supplierName, confirmedAmountMinor, timezone }: {
  snapshot: unknown; supplierName?: string; confirmedAmountMinor?: string; timezone?: string;
}) {
  const parsed = orderProposalSnapshotSchema.safeParse(snapshot);
  if (!parsed.success) return null;
  const platforma = parsed.data.proposal.delivery.method === "PLATFORMA";
  const trips = platforma ? platformaDeliveryTrips(parsed.data) : supplierDeliveryTrips(parsed.data);
  if (!trips.length) return null;
  const currency = parsed.data.money.currency;
  let available = BigInt(confirmedAmountMinor ?? "0");
  const date = new Intl.DateTimeFormat("ru-KZ", { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  return <Section title={platforma ? `График доставки Platforma · ${parsed.data.platformaTariff?.provider}` : "График доставки поставщика"}>
    {trips.map(trip => {
      const total = BigInt(trip.totalAmountMinor);
      const payableToSupplier = platforma ? BigInt(trip.goodsAmountMinor) : total;
      const applied = available < payableToSupplier ? available : payableToSupplier;
      available -= applied;
      return <article key={trip.number} className="dm-order-card">
        <h3>Выезд {trip.number}</h3>
        <p>{date.format(new Date(trip.readyAt))} · {trip.destination}</p>
        <ul>{trip.items.map(line => <li key={line.itemId}>{line.name} · {line.quantity}</li>)}</ul>
        <p>Товар: {formatMoney(trip.goodsAmountMinor, currency)}</p>
        <p>Доставка: {formatMoney(trip.deliveryAmountMinor, currency)}</p>
        <p><strong>Итого за выезд: {formatMoney(total, currency)}</strong></p>
        <p>{platforma ? "Получатель оплаты за товар" : "Получатель платежа"}: {supplierName || "поставщик заказа"}</p>
        {platforma ? <p>Получатель оплаты доставки: Platforma</p> : null}
        {confirmedAmountMinor !== undefined && applied < payableToSupplier ? <p>{platforma ? "Остаток за товар" : "Остаток к оплате за выезд"}: {formatMoney(payableToSupplier - applied, currency)}</p> : null}
      </article>;
    })}
    <p><strong>Общий итог: {formatMoney(parsed.data.money.totalAmountMinor, currency)}</strong></p>
  </Section>;
}
