import { orderProposalSnapshotSchema, platformaDeliveryTrips, type OrderWorkflowResponse } from "@marketplace/schemas";
import { DmButton } from "./actions";
import { formatMoney } from "./money";
import { Section } from "./primitives";
import type { WorkflowAction } from "./order-workflow-command";

const carrierStatusLabel = {
  BOOKED: "Заявка принята перевозчиком",
  IN_TRANSIT: "Партия в пути",
  HANDED_OVER: "Перевозчик подтвердил вручение",
  CANCELLED: "Заявка отменена",
};
const bookingIssueLabel = {
  RESPONSE_UNKNOWN: "Перевозчик не подтвердил заявку. Сверяем её статус. Повторная оплата не нужна.",
  REJECTED: "Перевозчик отклонил заявку. Оператор получил обращение. Оплата товара сохранена.",
  NOT_BOOKED: "Заявка не создана, срок гарантии закончился. Доставку можно отменить и вернуть её оплату.",
};

export function PlatformaDeliveryPanel({ data, buyer, supplier, busy, canAct, perform }: {
  data: OrderWorkflowResponse; buyer: boolean; supplier: boolean; busy: boolean;
  canAct: (action: WorkflowAction["action"]) => boolean;
  perform: (action: WorkflowAction) => Promise<void>;
}) {
  const parsed = orderProposalSnapshotSchema.safeParse(data.order.agreedProposalSnapshot);
  const progress = data.platformaDelivery;
  if (!progress || !parsed.success) return null;
  const trips = platformaDeliveryTrips(parsed.data);
  const currency = data.order.currency;
  return <Section title="Доставка через Platforma · тестовый режим">
    {trips.map(trip => {
      const current = progress.trips.find(entry => entry.number === trip.number);
      if (!current) return null;
      return <article key={trip.number} className="dm-order-card">
        <h3>Отправление {trip.number}</h3>
        <p>{trip.destination} · {new Intl.DateTimeFormat("ru-KZ", { dateStyle: "medium", timeStyle: "short", timeZone: data.order.responseCalendar?.calendar.timezone }).format(new Date(trip.readyAt))}</p>
        <ul>{trip.items.map(line => <li key={line.itemId}>{line.name} · {line.quantity}</li>)}</ul>
        <p>Товар поставщику: {formatMoney(trip.goodsAmountMinor, currency)} · {current.goodsPaid ? "Оплачен" : "Ожидает оплаты"}</p>
        <p>Доставка получателю «{progress.recipientName}»: {formatMoney(trip.deliveryAmountMinor, currency)} · {current.refund ? "Отменена" : current.deliveryPaid ? "Оплачена" : "Ожидает оплаты"}</p>
        <p>{current.ready ? "Партия готова" : "Ожидаем готовности поставщика"}</p>
        {current.carrierRequest ? <p>Тестовая заявка перевозчику создана: {current.carrierRequest}</p> : null}
        {current.carrierStatus ? <p>{carrierStatusLabel[current.carrierStatus]}</p> : null}
        {current.bookingIssue ? <p role="status">{bookingIssueLabel[current.bookingIssue]}</p> : null}
        {current.refund ? <p>Тестовый возврат доставки: {formatMoney(current.refund.amountMinor, currency)}. Товар этой партии остаётся в заказе.</p> : null}
        {current.blocked && !current.bookingIssue && !current.refund && !current.carrierRequest && current.ready ? <p>Проверьте срок счёта и гарантии доставки.</p> : null}
        {progress.enabled && buyer && !current.deliveryPaid && canAct("PAY_PLATFORM_DELIVERY") ? <DmButton disabled={busy || current.blocked}
          onClick={() => void perform({ action: "PAY_PLATFORM_DELIVERY", tripNumber: trip.number })}>Оплатить доставку {trip.number} (тест)</DmButton> : null}
        {progress.enabled && supplier && !current.ready && canAct("READY_PLATFORM_DELIVERY") ? <DmButton disabled={busy || current.blocked}
          onClick={() => void perform({ action: "READY_PLATFORM_DELIVERY", tripNumber: trip.number })}>Партия {trip.number} готова</DmButton> : null}
        {progress.enabled && supplier && current.bookingIssue === "RESPONSE_UNKNOWN" && canAct("RECONCILE_PLATFORMA_TEST_BOOKING") ? <DmButton disabled={busy}
          onClick={() => void perform({ action: "RECONCILE_PLATFORMA_TEST_BOOKING", tripNumber: trip.number })}>Сверить заявку партии {trip.number} (тест)</DmButton> : null}
        {progress.enabled && supplier && canAct("UPDATE_PLATFORMA_TEST_CARRIER") && current.carrierStatus === "BOOKED" ? <DmButton disabled={busy}
          onClick={() => void perform({ action: "UPDATE_PLATFORMA_TEST_CARRIER", tripNumber: trip.number, status: "IN_TRANSIT" })}>Передать перевозчику партию {trip.number} (тест)</DmButton> : null}
        {progress.enabled && supplier && canAct("UPDATE_PLATFORMA_TEST_CARRIER") && current.carrierStatus === "IN_TRANSIT" ? <DmButton disabled={busy}
          onClick={() => void perform({ action: "UPDATE_PLATFORMA_TEST_CARRIER", tripNumber: trip.number, status: "HANDED_OVER" })}>Подтвердить вручение партии {trip.number} (тест)</DmButton> : null}
        {progress.enabled && buyer && current.canCancel && canAct("CANCEL_PLATFORMA_DELIVERY") ? <DmButton appearance="secondary" disabled={busy}
          onClick={() => void perform({ action: "CANCEL_PLATFORMA_DELIVERY", tripNumber: trip.number })}>Отменить доставку {trip.number} и вернуть оплату (тест)</DmButton> : null}
      </article>;
    })}
  </Section>;
}
