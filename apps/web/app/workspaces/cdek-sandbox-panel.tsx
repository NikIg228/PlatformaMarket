"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { MarketplaceApiClient } from "@marketplace/api-client";
import { cdekSandboxQuoteInputSchema, type CdekCities, type CdekSandboxQuote } from "@marketplace/schemas";
import { DmButton, DmField, DmInput, DmSelect, Section } from "@marketplace/ui";
import { LoadingState } from "@marketplace/ui/loading-state";
import { ErrorState } from "@marketplace/ui/primitives";
import { formatMoney } from "@marketplace/ui/money";
import styles from "./cdek-sandbox.module.css";
import { CdekSandboxShipmentPanel } from "./cdek-sandbox-shipment";
import { emptyCdekParcel, type CdekCityDraft } from "./cdek-sandbox-draft";
import { useCdekDraft } from "./use-cdek-draft";

const copy = {
  ru: { title: "Доставка СДЭК: тестовый расчёт", notice: "Учебные тарифы. Расчёт не меняет сумму заказа и не создаёт отправление.", from: "Город отправления", to: "Город получения", search: "Найти город", choose: "Выберите город", none: "Город не найден в учебном справочнике. Уточните название.", cityLoading: "Ищем города…", weight: "Вес с упаковкой, г", length: "Длина, см", width: "Ширина, см", height: "Высота, см", calculate: "Рассчитать доставку", calculating: "Рассчитываем доставку…", loading: "Проверяем тестовое подключение…", disabled: "Тестовое подключение не настроено на сервере.", retry: "Повторить проверку", failed: "Не удалось получить данные СДЭК. Повторите попытку, введённые данные сохранены.", invalid: "Выберите оба города и укажите целые положительные вес и размеры упаковки.", empty: "Для этого маршрута и упаковки учебный API не вернул тарифов.", tariff: "Учебный тариф", select: "Выберите тариф", chosen: "Выбран для тестового расчёта. В заказ не сохранён.", days: "дн.", package: "Одно грузовое место", modes: ["", "От двери до двери", "От двери до ПВЗ", "От ПВЗ до двери", "От ПВЗ до ПВЗ"] },
  kk: { title: "СДЭК жеткізуі: сынақ есебі", notice: "Оқу тарифтері. Есеп тапсырыс сомасын өзгертпейді және жөнелтілім жасамайды.", from: "Жөнелту қаласы", to: "Алу қаласы", search: "Қаланы табу", choose: "Қаланы таңдаңыз", none: "Қала оқу анықтамалығында табылмады. Атауын нақтылаңыз.", cityLoading: "Қалалар ізделуде…", weight: "Қаптамамен салмағы, г", length: "Ұзындығы, см", width: "Ені, см", height: "Биіктігі, см", calculate: "Жеткізуді есептеу", calculating: "Жеткізу есептелуде…", loading: "Сынақ қосылымы тексерілуде…", disabled: "Серверде сынақ қосылымы бапталмаған.", retry: "Қайта тексеру", failed: "СДЭК деректері алынбады. Қайта көріңіз, енгізілген деректер сақталды.", invalid: "Екі қаланы таңдап, қаптаманың салмағы мен өлшемдерін оң бүтін сандармен көрсетіңіз.", empty: "Оқу API осы бағыт пен қаптама үшін тарифтерді қайтармады.", tariff: "Оқу тарифі", select: "Тарифті таңдаңыз", chosen: "Сынақ есебі үшін таңдалды. Тапсырысқа сақталмады.", days: "күн", package: "Бір жүк орны", modes: ["", "Есіктен есікке", "Есіктен беру пунктіне", "Беру пунктінен есікке", "Беру пунктінен беру пунктіне"] },
};
type Text = typeof copy.ru;
function CityField({ api, orderId, label, text, value, onChange, disabled }: { api: MarketplaceApiClient; orderId: string; label: string; text: Text; value: CdekCityDraft; onChange: (value: CdekCityDraft) => void; disabled: boolean }) {
  const id = useId();
  const { query, city } = value;
  const [rows, setRows] = useState<CdekCities | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  const search = async () => {
    if (query.trim().length < 2 || busy) return;
    const current = ++generation.current; setBusy(true); setError(false); setRows(null); onChange({ query, city: null });
    try { const result = await api.cdekSandboxCities(orderId, query.trim()); if (generation.current === current) setRows(result); }
    catch { if (generation.current === current) setError(true); }
    finally { if (generation.current === current) setBusy(false); }
  };
  return <div className={styles.stack}>
    <DmField label={label}><DmInput id={id} aria-label={label} value={query} maxLength={100} disabled={disabled || busy} onChange={(_, data) => { generation.current++; setRows(null); onChange({ query: data.value, city: null }); }} /></DmField>
    <DmButton disabled={disabled || busy || query.trim().length < 2} onClick={() => void search()} aria-label={`${text.search}: ${label}`}>{text.search}</DmButton>
    {busy ? <LoadingState presentation="inline" label={text.cityLoading} /> : null}
    {error ? <ErrorState title="" description={text.failed} presentation="inline" /> : null}
    {rows?.length === 0 ? <p role="status">{text.none}</p> : null}
    {(rows?.length || city) ? <DmField label={`${label}: ${text.choose}`}><DmSelect aria-label={`${label}: ${text.choose}`} value={city ? String(city.code) : ""} disabled={disabled || busy} onChange={(_, data) => { onChange({ query, city: (rows ?? (city ? [city] : [])).find(row => String(row.code) === data.value) ?? null }); }}>
      <option value="">{text.choose}</option>{(rows ?? (city ? [city] : [])).map(row => <option key={row.code} value={row.code}>{row.city}{row.region ? ` (${row.region})` : ""}</option>)}
    </DmSelect></DmField> : null}
  </div>;
}

export function CdekSandboxPanel({ api, orderId, locale = "ru", supplier = false, storageKey }: { api: MarketplaceApiClient; orderId: string; locale?: "ru" | "kk"; supplier?: boolean; storageKey?: string }) {
  const text = copy[locale];
  const extra = locale === "kk"
    ? { parcel: "Жүк орны", add: "Жүк орнын қосу", remove: "Орынды алып тастау", draft: "Енгізілген деректер осы қойындыда 8 сағат сақталады. Қайта ашқаннан кейін тарифті қайта есептеп, таңдаңыз.", storageError: "Браузер енгізілген деректерді сақтай алмады. Бетті жаппаңыз немесе жаңартпаңыз.", savedTariff: "Черновиктегі тариф", savedPoints: "Черновиктегі пункттер" }
    : { parcel: "Грузовое место", add: "Добавить грузовое место", remove: "Удалить место", draft: "Ввод сохраняется в этой вкладке на 8 часов. После повторного открытия пересчитайте и выберите тариф.", storageError: "Браузер не смог сохранить ввод. Не закрывайте и не перезагружайте страницу.", savedTariff: "Тариф в черновике", savedPoints: "ПВЗ в черновике" };
  const { draft, setDraft, ready, storageFailed } = useCdekDraft(storageKey);
  const [enabled, setEnabled] = useState<boolean | null>(null), [connectionError, setConnectionError] = useState(false), [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<CdekSandboxQuote | null>(null), [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const generation = useRef(0), lock = useRef(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const chosenTariff = result?.tariffs.find(row => String(row.code) === selected);
  useEffect(() => {
    let alive = true; setEnabled(null); setConnectionError(false);
    void api.cdekSandboxStatus(orderId).then(value => { if (alive) setEnabled(value.enabled); }).catch(() => { if (alive) setConnectionError(true); });
    return () => { alive = false; generation.current++; };
  }, [api, orderId, attempt]);
  const invalidate = () => { generation.current++; setResult(null); setSelected(""); setError(""); };
  const invalidateDraft = () => { invalidate(); setDraft(previous => ({ ...previous, tariff: "", points: { from: "", to: "" } })); };
  const packages = draft.parcels.map(({ weight, length, width, height }) => ({ weight: Number(weight), length: Number(length), width: Number(width), height: Number(height) }));
  const calculate = async () => {
    if (lock.current) return;
    const parsed = cdekSandboxQuoteInputSchema.safeParse({ fromCityCode: draft.from.city?.code, toCityCode: draft.to.city?.code, packages });
    if (!parsed.success) { setError(text.invalid); return; }
    invalidate(); const current = generation.current; lock.current = true; setBusy(true);
    try { const quote = await api.cdekSandboxQuote(orderId, parsed.data); if (generation.current === current) setResult(quote); }
    catch { if (generation.current === current) setError(text.failed); }
    finally { lock.current = false; setBusy(false); }
  };
  return <Section title={text.title} description={text.notice}>
    {connectionError ? <ErrorState title="" description={text.failed} presentation="inline" action={<DmButton onClick={() => setAttempt(value => value + 1)}>{text.retry}</DmButton>} /> : enabled === null || !ready ? <LoadingState label={text.loading} /> : !enabled ? <p role="status">{text.disabled}</p> : <div className={styles.stack}>
      {storageKey ? <p>{extra.draft}</p> : null}
      {storageFailed ? <ErrorState title="" description={extra.storageError} presentation="inline" /> : null}
      <div className={styles.form}>
        <CityField api={api} orderId={orderId} label={text.from} text={text} value={draft.from} disabled={busy} onChange={value => { invalidateDraft(); setDraft(previous => ({ ...previous, from: value })); }} />
        <CityField api={api} orderId={orderId} label={text.to} text={text} value={draft.to} disabled={busy} onChange={value => { invalidateDraft(); setDraft(previous => ({ ...previous, to: value })); }} />
      </div>
      {draft.parcels.map((parcel, index) => <div className={styles.stack} key={parcel.id} role="group" aria-label={`${extra.parcel} ${index + 1}`}>
        <h3>{extra.parcel} {index + 1}</h3>
        <div className={styles.form}>{(["weight", "length", "width", "height"] as const).map(key => <DmField label={text[key]} key={key} required><DmInput aria-label={`${text[key]}: ${index + 1}`} type="number" min={1} max={key === "weight" ? 100000 : 300} maxLength={12} step={1} value={parcel[key]} disabled={busy} onChange={(_, data) => { invalidateDraft(); setDraft(previous => ({ ...previous, parcels: previous.parcels.map(row => row.id === parcel.id ? { ...row, [key]: data.value.slice(0, 12) } : row) })); }} /></DmField>)}</div>
        {draft.parcels.length > 1 ? <DmButton disabled={busy} aria-label={`${extra.remove} ${index + 1}`} onClick={() => { invalidateDraft(); setDraft(previous => ({ ...previous, parcels: previous.parcels.filter(row => row.id !== parcel.id) })); addButton.current?.focus(); }}>{extra.remove}</DmButton> : null}
      </div>)}
      <DmButton ref={addButton} disabled={busy || draft.parcels.length >= 20} onClick={() => { invalidateDraft(); setDraft(previous => previous.parcels.length >= 20 ? previous : ({ ...previous, parcels: [...previous.parcels, emptyCdekParcel(crypto.randomUUID())] })); }}>{extra.add}</DmButton>
      {!result && draft.tariff ? <p>{extra.savedTariff}: {draft.tariff}. {extra.savedPoints}: {draft.points.from || "—"} → {draft.points.to || "—"}</p> : null}
      {error ? <ErrorState title="" description={error} presentation="inline" /> : null}
      <DmButton appearance="primary" onClick={() => void calculate()} disabled={busy}>{text.calculate}</DmButton>
      {busy ? <LoadingState presentation="inline" label={text.calculating} /> : null}
      {result?.tariffs.length === 0 ? <p role="status">{text.empty}</p> : null}
      {result && result.tariffs.length > 0 ? <DmField label={text.tariff}><DmSelect aria-label={text.tariff} value={selected} onChange={(_, data) => { setSelected(data.value); setDraft(previous => ({ ...previous, tariff: data.value, points: previous.tariff === data.value ? previous.points : { from: "", to: "" } })); }}>
        <option value="">{text.select}</option>{result.tariffs.map(row => <option key={row.code} value={row.code}>{row.name}: {text.modes[row.deliveryMode]}, {formatMoney(row.amountMinor, result.currency)}, {row.minDays}–{row.maxDays} {text.days}</option>)}
      </DmSelect></DmField> : null}
      {chosenTariff && result ? <div role="status"><p>{chosenTariff.name}: {text.modes[chosenTariff.deliveryMode]}, {formatMoney(chosenTariff.amountMinor, result.currency)}, {chosenTariff.minDays}–{chosenTariff.maxDays} {text.days}</p><p>{text.chosen}</p></div> : null}
      <CdekSandboxShipmentPanel api={api} orderId={orderId} locale={locale} supplier={supplier} draftPoints={draft.points} onPointsChange={points => setDraft(previous => ({ ...previous, points }))} selection={chosenTariff?.deliveryMode === 4 && draft.from.city && draft.to.city ? {fromCityCode:draft.from.city.code,toCityCode:draft.to.city.code,packages,tariffCode:chosenTariff.code,expectedAmountMinor:chosenTariff.amountMinor} : null}/>
    </div>}
  </Section>;
}
