"use client";
import { useEffect, useRef, useState } from "react";
import type { MarketplaceApiClient } from "@marketplace/api-client";
import type { CdekPoint, CdekSandboxBookingInput, CdekSandboxShipment } from "@marketplace/schemas";
import { DmButton, DmField, DmSelect, PermissionFields } from "@marketplace/ui";
import { LoadingState } from "@marketplace/ui/loading-state";
import { ErrorState } from "@marketplace/ui/primitives";
import { formatMoney } from "@marketplace/ui/money";
import styles from "./cdek-sandbox.module.css";

const copy = {
  ru: { title:"Тестовое отправление", notice:"Одна учебная заявка на заказ. СДЭК получит выбранные ПВЗ и упаковку, фиксированные тестовые контакты и тестовый товар. Данные участников и товары заказа не передаются.", pvz:"Для оформления выберите тариф от ПВЗ до ПВЗ.", load:"Загрузить ПВЗ", loading:"Загружаем тестовое отправление…", pointsLoading:"Загружаем пункты СДЭК…", from:"ПВЗ отправления", to:"ПВЗ получения", choose:"Выберите пункт", empty:"Подходящие пункты не найдены. Выберите другой город.", create:"Создать тестовое отправление", refresh:"Проверить статус СДЭК", retry:"Повторить загрузку", cancel:"Отменить тестовое отправление", confirm:"Подтвердить отмену в песочнице", back:"Сохранить отправление", cancelNotice:"Отмена будет отправлена в учебный API СДЭК. Сам заказ Market останется без изменений.", busy:"Обрабатываем тестовое отправление…", failed:"Не удалось завершить действие. Ввод сохранён. Проверьте статус отправления перед повтором; при изменении тарифа пересчитайте доставку.", invalid:"Выберите оба ПВЗ.", unknown:"Результат пока не подтверждён. Проверяйте статус: повторная заявка автоматически не отправляется.", number:"Номер учебной заявки", track:"Тестовый трек-номер", provider:"Последний статус, полученный от СДЭК", viewOnly:"Оформление доступно поставщику с правом управления отправлениями.", states:{CREATING:"Запрос создаётся",UNKNOWN:"Результат создания неизвестен",SUBMITTED:"Запрос принят СДЭК",REJECTED:"Результат создания требует проверки",CANCEL_PENDING:"Отмена отправлена, ждём подтверждения",CANCEL_UNKNOWN:"Результат отмены неизвестен",CANCELLED:"Отмена подтверждена СДЭК"} },
  kk: { title:"Сынақ жөнелтілімі", notice:"Әр тапсырысқа бір оқу өтінімі. СДЭК таңдалған пункттерді, қаптаманы, бекітілген сынақ байланыстары мен сынақ тауарын алады. Қатысушылар мен тапсырыс тауарлары берілмейді.", pvz:"Рәсімдеу үшін пункттен пунктке тарифін таңдаңыз.", load:"Пункттерді жүктеу", loading:"Сынақ жөнелтілімі жүктелуде…", pointsLoading:"СДЭК пункттері жүктелуде…", from:"Жөнелту пункті", to:"Алу пункті", choose:"Пунктті таңдаңыз", empty:"Сәйкес пункттер табылмады. Басқа қаланы таңдаңыз.", create:"Сынақ жөнелтілімін жасау", refresh:"СДЭК күйін тексеру", retry:"Қайта жүктеу", cancel:"Сынақ жөнелтілімін болдырмау", confirm:"Құмсалғышта болдырмауды растау", back:"Жөнелтілімді сақтау", cancelNotice:"Болдырмау СДЭК оқу API-іне жіберіледі. Market тапсырысы өзгермейді.", busy:"Сынақ жөнелтілімі өңделуде…", failed:"Әрекет аяқталмады. Енгізілген деректер сақталды. Қайталау алдында жөнелтілім күйін тексеріңіз; тариф өзгерсе, жеткізуді қайта есептеңіз.", invalid:"Екі пунктті таңдаңыз.", unknown:"Нәтиже әлі расталмады. Күйін тексеріңіз: қайталама өтінім автоматты жіберілмейді.", number:"Оқу өтінімінің нөмірі", track:"Сынақ трек-нөмірі", provider:"СДЭК-тен алынған соңғы күй", viewOnly:"Рәсімдеу жөнелтілімдерді басқару құқығы бар жеткізушіге қолжетімді.", states:{CREATING:"Сұрау жасалуда",UNKNOWN:"Жасау нәтижесі белгісіз",SUBMITTED:"СДЭК сұрауды қабылдады",REJECTED:"Жасау нәтижесін тексеру қажет",CANCEL_PENDING:"Болдырмау жіберілді, растауды күтеміз",CANCEL_UNKNOWN:"Болдырмау нәтижесі белгісіз",CANCELLED:"СДЭК болдырмауды растады"} },
};
export type CdekBookingSelection = Omit<CdekSandboxBookingInput, "shipmentPoint" | "deliveryPoint">;

export function CdekSandboxShipmentPanel({api,orderId,locale,selection,supplier,draftPoints,onPointsChange}: {api:MarketplaceApiClient;orderId:string;locale:"ru"|"kk";selection:CdekBookingSelection|null;supplier:boolean;draftPoints?:{from:string;to:string};onPointsChange?:(value:{from:string;to:string})=>void}) {
  const text=copy[locale];
  const [shipment,setShipment]=useState<CdekSandboxShipment|null>(null),[loaded,setLoaded]=useState(false),[error,setError]=useState("");
  const [points,setPoints]=useState<{from:CdekPoint[];to:CdekPoint[]}|null>(null),[from,setFrom]=useState(""),[to,setTo]=useState("");
  const [busy,setBusy]=useState(false),[pointsBusy,setPointsBusy]=useState(false),[confirm,setConfirm]=useState(false),[attempt,setAttempt]=useState(0);
  const generation=useRef(0),lock=useRef(false);
  const selectionKey=JSON.stringify(selection);
  useEffect(()=>{ generation.current++; setPoints(null);setFrom("");setTo("");setError("");setPointsBusy(false); },[selectionKey]);
  useEffect(()=>{let alive=true;setLoaded(false);setError("");void api.cdekSandboxShipment(orderId).then(value=>{if(alive){setShipment(value);setLoaded(true);}}).catch(()=>{if(alive)setError(text.failed);});return()=>{alive=false;generation.current++;};},[api,orderId,attempt,text.failed]);
  const loadPoints=async()=>{
    if(!selection||pointsBusy)return; const current=++generation.current;setPointsBusy(true);setError("");setPoints(null);setFrom("");setTo("");
    try { const [a,b]=await Promise.all([api.cdekSandboxPoints(orderId,selection.fromCityCode,"send"),api.cdekSandboxPoints(orderId,selection.toCityCode,"receive")]); if(current===generation.current){setPoints({from:a,to:b});const restored={from:a.some(row=>row.code===draftPoints?.from)?draftPoints!.from:"",to:b.some(row=>row.code===draftPoints?.to)?draftPoints!.to:""};setFrom(restored.from);setTo(restored.to);onPointsChange?.(restored);} }
    catch {if(current===generation.current)setError(text.failed);} finally {if(current===generation.current)setPointsBusy(false);}
  };
  const run=async(kind:"create"|"refresh"|"cancel")=>{
    if(lock.current)return;
    if(kind==="create"&&(!selection||!from||!to)){setError(text.invalid);return;}
    lock.current=true;setBusy(true);setError("");
    try {const value=kind==="create"?await api.cdekSandboxBook(orderId,{...selection!,shipmentPoint:from,deliveryPoint:to}):kind==="cancel"?await api.cdekSandboxCancel(orderId):await api.cdekSandboxRefresh(orderId);setShipment(value);setConfirm(false);}
    catch {setError(text.failed); if(kind==="create") {try {const saved=await api.cdekSandboxShipment(orderId);if(saved)setShipment(saved);} catch {/* Keep the original failure and form for an explicit status check. */}}}
    finally {lock.current=false;setBusy(false);}
  };
  const pointField=(side:"from"|"to",value:string,setValue:(value:string)=>void)=>{
    const rows=points?.[side]??[],chosen=rows.find(row=>row.code===value);
    return <div className={styles.stack}><DmField label={text[side]}><DmSelect aria-label={text[side]} disabled={busy} value={value} onChange={(_,data)=>{setValue(data.value);setError("");onPointsChange?.({from,to,[side]:data.value});}}><option value="">{text.choose}</option>{rows.map(row=><option value={row.code} key={row.code}>{row.code}: {row.address}</option>)}</DmSelect></DmField>{chosen?<p>{chosen.name}: {chosen.address}. {chosen.workTime}</p>:null}</div>;
  };
  return <div className={styles.stack}>
    <h3>{text.title}</h3><p>{text.notice}</p>
    {error?<ErrorState title="" description={error} presentation="inline"/>:null}
    {!loaded ? error?<DmButton onClick={()=>setAttempt(value=>value+1)}>{text.retry}</DmButton>:<LoadingState label={text.loading}/>:shipment?<>
      <p role="status">{text.states[shipment.state]}</p>
      <p>{text.number}: {shipment.number}<br/>{text.track}: {shipment.trackingNumber??"—"}<br/>{text.provider}: {shipment.providerStatus??"—"}</p>
      <p>{shipment.selection.from.address} → {shipment.selection.to.address}<br/>{shipment.selection.tariffName}</p>
      <p>{locale==="kk"?"Оқу құны":"Учебная стоимость"}: {formatMoney(shipment.selection.input.expectedAmountMinor,"KZT")}<br/>{locale==="kk"?"Соңғы тексеру":"Последняя проверка"}: {new Intl.DateTimeFormat(locale==="kk"?"kk-KZ":"ru-KZ",{dateStyle:"short",timeStyle:"short"}).format(new Date(shipment.updatedAt))}</p>
      <ul>{shipment.selection.input.packages.map((parcel,index)=><li key={index}>{locale==="kk"?"Жүк орны":"Место"} {index+1}: {parcel.weight} {locale==="kk"?"г":"г"}, {parcel.length} × {parcel.width} × {parcel.height} {locale==="kk"?"см":"см"}</li>)}</ul>
      {["CREATING","UNKNOWN","REJECTED","CANCEL_PENDING","CANCEL_UNKNOWN"].includes(shipment.state)?<p>{text.unknown}</p>:null}
      {shipment.state!=="CANCELLED"?<DmButton disabled={busy} onClick={()=>void run("refresh")}>{text.refresh}</DmButton>:null}
      {supplier&&shipment.state==="SUBMITTED"&&Boolean(shipment.trackingNumber)?<PermissionFields required={["shipment.manage"]}>{confirm?<><p>{text.cancelNotice}</p><DmButton disabled={busy} onClick={()=>void run("cancel")}>{text.confirm}</DmButton><DmButton disabled={busy} onClick={()=>setConfirm(false)}>{text.back}</DmButton></>:<DmButton disabled={busy} onClick={()=>setConfirm(true)}>{text.cancel}</DmButton>}</PermissionFields>:null}
    </>:supplier?<PermissionFields required={["shipment.manage"]}>{!selection?<p>{text.pvz}</p>:<>
      <DmButton disabled={busy||pointsBusy} onClick={()=>void loadPoints()}>{text.load}</DmButton>
      {pointsBusy?<LoadingState presentation="inline" label={text.pointsLoading}/>:null}
      {points?points.from.length&&points.to.length?<><div className={styles.form}>{pointField("from",from,setFrom)}{pointField("to",to,setTo)}</div><DmButton appearance="primary" disabled={busy} onClick={()=>void run("create")}>{text.create}</DmButton></>:<p role="status">{text.empty}</p>:null}
      <DmButton disabled={busy} onClick={()=>setAttempt(value=>value+1)}>{text.retry}</DmButton>
    </>}</PermissionFields>:<p>{text.viewOnly}</p>}
    {busy?<LoadingState presentation="inline" label={text.busy}/>:null}
  </div>;
}
