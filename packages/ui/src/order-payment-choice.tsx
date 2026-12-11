"use client";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { ClinicPaymentMethod, OrderCardPaymentInput, OrderCardPaymentResult, OrderPaymentOptions } from "@marketplace/schemas";
import { DmButton, DmField } from "./controls";
import { DmDropdown } from "./dm-dropdown";
import { DmFeedback } from "./primitives";
import { LoadingState } from "./loading-state";
import { errorMessage } from "./format";
import { DmAction } from "./actions";

export type OrderPaymentApi = {
  orderPaymentOptions(id: string, signal?: AbortSignal): Promise<OrderPaymentOptions>;
  startOrderCardPayment(id: string, input: OrderCardPaymentInput): Promise<OrderCardPaymentResult>;
};
const labels = {
  ru: { title: "Способ оплаты", choose: "Выберите способ оплаты", CORPORATE_CARD: "Юрлицо · Оплата картой", BANK_TRANSFER: "Юрлицо · Банковский перевод", PERSONAL_CARD: "Физлицо · Оплата картой",
    loading: "Загружаем способы оплаты…", opening: "Открываем оплату…", pay: "Перейти к оплате картой", resume: "Продолжить оплату картой", retry: "Повторить проверку", error: "Не удалось загрузить оплату", failed: "Не удалось открыть оплату", pending: "Проверяем результат оплаты", declined: "Банк отклонил оплату. Выберите способ оплаты.", waiting: "Для банковского перевода дождитесь счёта поставщика.", unavailable: "Оплата картой пока недоступна.", unknown: "Проверьте состояние или повторите попытку. Повтор продолжит ту же оплату." },
  kk: { title: "Төлем тәсілі", choose: "Төлем тәсілін таңдаңыз", CORPORATE_CARD: "Заңды тұлға · Картамен төлеу", BANK_TRANSFER: "Заңды тұлға · Банк аударымы", PERSONAL_CARD: "Жеке тұлға · Картамен төлеу",
    loading: "Төлем тәсілдері жүктелуде…", opening: "Төлем ашылуда…", pay: "Картамен төлеуге өту", resume: "Картамен төлеуді жалғастыру", retry: "Қайта тексеру", error: "Төлемді жүктеу мүмкін болмады", failed: "Төлемді ашу мүмкін болмады", pending: "Төлем нәтижесі тексерілуде", declined: "Банк төлемді қабылдамады. Төлем тәсілін таңдаңыз.", waiting: "Банк аударымы үшін жеткізушінің шотын күтіңіз.", unavailable: "Картамен төлеу әзірге қолжетімсіз.", unknown: "Күйін тексеріңіз немесе қайталаңыз. Сол төлем жалғасады." },
};
const paymentStatus: Record<string, [string, string]> = {
  CAPTURED: ["Оплачено картой", "Картамен төленді"],
  PARTIALLY_REFUNDED: ["Часть оплаты возвращена", "Төлемнің бір бөлігі қайтарылды"],
  REFUNDED: ["Оплата возвращена", "Төлем қайтарылды"],
  CANCELLED: ["Оплата картой отменена", "Картамен төлем жойылды"],
  FAILED: ["Оплата картой не прошла", "Картамен төлем өтпеді"],
};

export function OrderPaymentChoice({ api, orderId, version, locale = "ru", onStarted, children, presentation = "dropdown", renderAction = action => action }: {
  api: OrderPaymentApi; orderId: string; version: number; locale?: "ru" | "kk"; onStarted: () => Promise<void>; children?: ReactNode;
  presentation?: "dropdown" | "choices"; renderAction?: (action: ReactNode) => ReactNode;
}) {
  const t = labels[locale], id = useId();
  const [data, setData] = useState<OrderPaymentOptions | null>(null);
  const [method, setMethod] = useState<ClinicPaymentMethod | "">("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(true);
  const pending = useRef<OrderCardPaymentInput | null>(null), locked = useRef(false), alive = useRef(true);
  const seenDecline = useRef<string | undefined>(undefined);
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const value = await api.orderPaymentOptions(orderId, signal);
      if (!alive.current || signal?.aborted) return;
      setData(value); setError("");
      if (value.cardPayment) setMethod(value.cardPayment.method);
      else if (value.declinedCardPaymentId && value.declinedCardPaymentId !== seenDecline.current) {
        seenDecline.current = value.declinedCardPaymentId;
        pending.current = null;
        setMethod("");
      }
    } catch (cause) { if (alive.current && !signal?.aborted) setError(errorMessage(cause)); }
    finally { if (alive.current && !signal?.aborted) setLoading(false); }
  }, [api, orderId]);
  useEffect(() => {
    alive.current = true; const controller = new AbortController(); void load(controller.signal);
    return () => { alive.current = false; controller.abort(); };
  }, [load, version]);
  const start = async () => {
    if (locked.current || !data || (method !== "CORPORATE_CARD" && method !== "PERSONAL_CARD")) return;
    locked.current = true; setBusy(true); setError("");
    pending.current ??= { method, expectedVersion: data.version, idempotencyKey: crypto.randomUUID() };
    try {
      const payment = await api.startOrderCardPayment(orderId, pending.current);
      if (!alive.current) return;
      await onStarted();
      if (!alive.current) return;
      if (payment.checkoutUrl) {
        const target = new URL(payment.checkoutUrl);
        if (target.protocol !== "https:") throw new Error(t.unavailable);
        window.location.assign(target.href);
      } else { await load(); }
    } catch (cause) {
      if (alive.current) setError(`${errorMessage(cause)} ${t.unknown}`);
    } finally { locked.current = false; if (alive.current) setBusy(false); }
  };
  if (loading && !data) return <LoadingState label={t.loading} />;
  if (!data) return <DmFeedback tone="danger" title={t.error} description={error} action={<DmButton onClick={() => void load()}>{t.retry}</DmButton>} />;
  const selected = data.methods.find(item => item.method === method);
  const card = data.cardPayment;
  return <section aria-label={t.title}>
    {error ? <DmFeedback tone="danger" title={t.failed} description={error} action={<DmButton disabled={busy || loading} onClick={() => void load()}>{t.retry}</DmButton>} /> : null}
    {!card && data.selectable && data.declinedCardPaymentId ? <p role="status">{t.declined}</p> : null}
    {card && (card.status !== "PENDING" || !card.checkoutUrl) ? <p role="status">{paymentStatus[card.status]?.[locale === "kk" ? 1 : 0] ?? t.pending}</p> : null}
    {data.selectable || card ? <DmField label={t.title} >
      {presentation === "choices" ? <div className="dm-order-payment-choices" role="group" aria-label={t.title}>
        {data.methods.map(item => <DmAction key={item.method} variant="choice" aria-pressed={method === item.method} disabled={busy || loading || !!card || !!pending.current} onClick={() => setMethod(item.method)}>{t[item.method]}</DmAction>)}
      </div> : <DmDropdown id={id} aria-label={t.title} value={method} disabled={busy || loading || !!card || !!pending.current} onChange={(_, value) => setMethod(value.value as ClinicPaymentMethod)}>
        <option value="" disabled>{t.choose}</option>
        {data.methods.map(item => <option key={item.method} value={item.method}>{t[item.method]}</option>)}
      </DmDropdown>}
    </DmField> : <p>{locale === "kk" ? "Төлем қазір қолжетімсіз. Тапсырыс күйін тексеріңіз." : data.reason}</p>}
    {method === "BANK_TRANSFER" ? (data.selectable ? children ?? <p>{t.waiting}</p> : null) : method ? <>
      {!card && !selected?.available ? <p role="status">{locale === "kk" ? t.unavailable : selected?.reason}</p> : null}
      {(!card || card.status === "PENDING") && renderAction(<DmButton appearance="primary" disabled={busy || loading || (!card && !selected?.available)} onClick={() => void start()}>
        {busy ? <LoadingState presentation="inline" label={t.opening} /> : card || pending.current ? t.resume : t.pay}
      </DmButton>)}
    </> : renderAction(<DmButton appearance="primary" disabled>{t.choose}</DmButton>)}
  </section>;
}
