'use client';
import {useEffect,useMemo,useRef,useState} from 'react';
import type {CartResponse,CartDeliveryAvailability,CartDeliveryQuote,CheckoutCartRequest,CdekPoint,DeliveryChoice} from '@marketplace/schemas';
import {DmButton,DmDropdown,DmField,DmInput,DmHeading,DmFeedback,LoadingState,formatMoney} from '@marketplace/ui';
import {CdekCityPicker} from './cdek-city-picker';
import {YandexDeliveryEstimate} from './yandex-delivery-estimate';
import {useWorkspace} from './workspace';
import {readCatalogDelivery} from '../../../buyer-web/app/features/purchasing/catalog-delivery-preference';
import styles from './purchase-delivery.module.css';
type Plan=NonNullable<CheckoutCartRequest['deliveryPlan']>;
export type SelectedDeliveryPlan={plan:Plan;amountMinor:string|null;version:number};
const labels:Record<DeliveryChoice,string>={PICKUP:'Самовывоз',SUPPLIER:'Доставка поставщика',CDEK:'СДЭК'};
export function PurchaseDeliveryPlan({cart,disabled,onChange,onMethodChange}:{cart:CartResponse;disabled:boolean;onChange:(value:SelectedDeliveryPlan|null)=>void;onMethodChange?:(method:string)=>void}){
  const {api,organizationId}=useWorkspace();
  const [availability,setAvailability]=useState<CartDeliveryAvailability|null>(null),[checking,setChecking]=useState(true),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
  const [method,setMethod]=useState(''),[methods,setMethods]=useState<Record<string,string>>({}),[city,setCity]=useState<{code:number;city:string}|null>(null),[address,setAddress]=useState(''),[mode,setMode]=useState('door'),[point,setPoint]=useState(''),[points,setPoints]=useState<CdekPoint[]>([]);
  const [quotes,setQuotes]=useState<Record<string,CartDeliveryQuote>>({}),[selected,setSelected]=useState<Record<string,number>>({}),[busy,setBusy]=useState(false),[pointsBusy,setPointsBusy]=useState(false),[quoteError,setQuoteError]=useState(''),[recalculate,setRecalculate]=useState(0),[expired,setExpired]=useState(false);
  const notify=useRef(onChange);notify.current=onChange;
  const storage=`delivery-plan:${organizationId}:${cart.id}`;
  const [restored,setRestored]=useState(false);
  useEffect(()=>{
    try {
      const value=JSON.parse(sessionStorage.getItem(storage)??'null');
      const preferred=readCatalogDelivery(organizationId,cart)?.method;
      const fallback=localStorage.getItem('market:delivery-preference');
      setMethod(value?.method || preferred || (fallback&&fallback in labels?fallback:''));
      if(value){setMethods(value.methods??{});setAddress(value.address??'');setMode(value.mode??'door');if(value.city?.code)setCity(value.city);setPoint(value.point??'');}
    } catch { /* Preferences are optional. */ }
    setRestored(true);
    // Restore once for the cart. Cart updates must not override the buyer's current choice.
  },[storage]);
  useEffect(()=>{if(restored)onMethodChange?.(method);},[restored,method,onMethodChange]);
  useEffect(()=>{if(restored)try{sessionStorage.setItem(storage,JSON.stringify({method,methods,city,address,mode,point}));}catch{}},[restored,storage,method,methods,city,address,mode,point]);
  useEffect(()=>{let alive=true;setChecking(true);setError('');notify.current(null);void api.cartDeliveryAvailability(cart.id).then(value=>{if(alive)setAvailability(value);}).catch(()=>{if(alive){setAvailability(null);setError('Не удалось проверить способы доставки.');}}).finally(()=>{if(alive)setChecking(false);});return()=>{alive=false;};},[api,cart.id,cart.version,attempt]);
  const suppliers=useMemo(()=>[...new Set(cart.items.map(x=>x.offer?.supplierOrganizationId).filter((x):x is string=>Boolean(x)))],[cart.items]);
  const groups=useMemo(()=>{
    const result:Array<{key:string;supplier:string;name:string;method:string;ids:string[]}>=[];
    for(const item of cart.items){
      const info=availability?.items.find(x=>x.offerId===item.offerId);if(!info)continue;
      const chosen=method==='MIXED'?methods[info.supplierOrganizationId]??'':method;
      const key=`${info.supplierOrganizationId}:${chosen==='CDEK'?info.warehouseId??'missing':'all'}`;
      const group=result.find(x=>x.key===key);
      if(group)group.ids.push(item.offerId);else result.push({key,supplier:info.supplierOrganizationId,name:item.offer?.supplier?.organization?.displayName??'Поставщик',method:chosen,ids:[item.offerId]});
    }
    return result;
  },[cart.items,availability,method,methods]);
  const cdekGroups=useMemo(()=>groups.filter(x=>x.method==='CDEK'),[groups]);
  const hasCdek=cdekGroups.length>0,hasOwn=groups.some(x=>x.method==='SUPPLIER');
  const allowed=Boolean(availability&&availability.cartVersion===cart.version&&groups.length&&groups.reduce((n,x)=>n+x.ids.length,0)===cart.items.length&&groups.every(group=>group.ids.every(id=>availability.items.find(x=>x.offerId===id)?.methods.includes(group.method as DeliveryChoice))));
  useEffect(()=>{let alive=true;setPoints([]);if(!hasCdek||mode!=='point'||!city){setPointsBusy(false);return;}setPointsBusy(true);setQuoteError('');void api.cartDeliveryPoints(cart.id,city.code).then(value=>{if(alive){setPoints(value);if(!value.length)setQuoteError('В этом городе нет доступных пунктов выдачи.');}}).catch(()=>{if(alive)setQuoteError('Не удалось загрузить пункты выдачи. Повторите расчёт.');}).finally(()=>{if(alive)setPointsBusy(false);});return()=>{alive=false;};},[api,cart.id,city,mode,hasCdek,recalculate]);
  const destination=mode==='point'?points.find(x=>x.code===point)?.address??'':address.trim();
  useEffect(()=>{
    let alive=true;setQuotes({});setSelected({});setExpired(false);notify.current(null);
    if(!hasCdek||!allowed||disabled||checking||!city||destination.length<5||(mode==='point'&&!point)){setBusy(false);return;}
    setBusy(true);setQuoteError('');
    const timer=setTimeout(()=>{void Promise.all(cdekGroups.map(async group=>[group.key,await api.cartDeliveryQuote(cart.id,{expectedVersion:cart.version,offerIds:group.ids,toCityCode:city.code,destination,...(mode==='point'?{deliveryPoint:point}:{})})] as const)).then(result=>{if(alive)setQuotes(Object.fromEntries(result));}).catch(cause=>{if(alive)setQuoteError(cause instanceof Error?cause.message:'Не удалось рассчитать все отправления.');}).finally(()=>{if(alive)setBusy(false);});},700);
    return()=>{alive=false;clearTimeout(timer);};
  },[api,cart.id,cart.version,cdekGroups,hasCdek,allowed,disabled,checking,city,destination,mode,point,recalculate]);
  useEffect(()=>{const expires=Object.values(quotes).map(x=>Date.parse(x.expiresAt));if(!expires.length)return;const timer=setTimeout(()=>{setExpired(true);setSelected({});notify.current(null);},Math.max(0,Math.min(...expires)-Date.now()));return()=>clearTimeout(timer);},[quotes]);
  useEffect(()=>{
    if(!allowed||checking||disabled||busy||expired||(hasOwn&&address.trim().length<5)){notify.current(null);return;}
    const plan:Plan=[];let amount=BigInt(0);
    for(const group of groups){
      if(group.method==='CDEK'){
        const quote=quotes[group.key],code=selected[group.key],tariff=quote?.tariffs.find(x=>x.code===code);
        if(!quote||!tariff||Date.parse(quote.expiresAt)<=Date.now()){notify.current(null);return;}
        amount+=BigInt(tariff.amountMinor);plan.push({offerIds:group.ids,request:{method:'CDEK_SANDBOX',quoteId:quote.id,tariffCode:code}});
      }else plan.push({offerIds:group.ids,request:group.method==='PICKUP'?{method:'PICKUP'}:{method:'SUPPLIER',address:address.trim()}});
    }
    notify.current({plan,amountMinor:hasOwn?null:amount.toString(),version:cart.version});
  },[allowed,checking,disabled,busy,expired,hasOwn,address,groups,quotes,selected,cart.version]);
  useEffect(()=>()=>notify.current(null),[]);
  return <div className={styles.stack}>
    {checking&&<LoadingState presentation="inline" label="Проверяем способы получения…"/>}
    {error&&<DmFeedback tone="warning" title="Доставка не проверена" description={error} action={<DmButton onClick={()=>setAttempt(x=>x+1)}>Повторить</DmButton>}/>}
    {availability&&<>
      <DmField label="Способ получения"><DmDropdown value={method} disabled={disabled||checking} onChange={(_,data)=>{notify.current(null);setMethod(data.value);}}><option value="" disabled>Выберите способ</option>{(Object.keys(labels) as DeliveryChoice[]).map(value=><option key={value} value={value} disabled={!availability.common.includes(value)}>{labels[value]}{!availability.common.includes(value)?' — не для всех товаров':''}</option>)}<option value="YANDEX" disabled={!availability.items.length||!availability.items.every(x=>x.yandexEstimate?.ready)}>Яндекс Go · предварительный расчёт</option>{method==='JANAPOST'&&<option value="JANAPOST" disabled>Jańa Post · тестовый расчёт</option>}<option value="MIXED">Отдельно по поставщикам</option></DmDropdown></DmField>
      {!availability.common.includes('CDEK')&&<details><summary>СДЭК: доступны {availability.items.filter(x=>x.methods.includes('CDEK')).length} из {availability.items.length} позиций</summary>{availability.items.filter(x=>!x.methods.includes('CDEK')).map(x=><p key={x.offerId} className={styles.note}><a href={`#delivery-item-${x.offerId}`}>{x.name}</a>: {x.cdekReason}. Можно отложить позицию в черновик или выбрать другое предложение в каталоге.</p>)}</details>}
      {method==='YANDEX'&&availability.items.length>0&&availability.items.every(x=>x.yandexEstimate?.ready)&&<YandexDeliveryEstimate cart={cart} disabled={disabled}/>}
      {method==='YANDEX'&&!availability.items.every(x=>x.yandexEstimate?.ready)&&<p role="status" className={styles.note}>Для отправки заказа выберите доступный способ доставки.</p>}
      {availability.items.some(x=>x.yandexEstimate)&&!availability.items.every(x=>x.yandexEstimate?.ready)&&<details><summary>Яндекс: доступны для расчёта {availability.items.filter(x=>x.yandexEstimate?.ready).length} из {availability.items.length} позиций</summary>{availability.items.filter(x=>!x.yandexEstimate?.ready).map(x=><p key={x.offerId} className={styles.note}><a href={`#delivery-item-${x.offerId}`}>{x.name}</a>: {x.yandexEstimate?.reason??'Данные доставки не проверены'}. Выберите другое предложение или отложите позицию.</p>)}</details>}
      {method==='MIXED'&&suppliers.map(id=>{
        const items=availability.items.filter(x=>x.supplierOrganizationId===id),name=cart.items.find(x=>x.offer?.supplierOrganizationId===id)?.offer?.supplier?.organization?.displayName??'Поставщик';
        return <DmField key={id} label={name}><DmDropdown value={methods[id]??''} disabled={disabled} onChange={(_,data)=>setMethods(current=>({...current,[id]:data.value}))}><option value="" disabled>Выберите способ</option>{(Object.keys(labels) as DeliveryChoice[]).filter(value=>items.length&&items.every(x=>x.methods.includes(value))).map(value=><option key={value} value={value}>{labels[value]}</option>)}</DmDropdown></DmField>;
      })}
      {method&&method!=='YANDEX'&&!allowed&&!checking&&<p role="status" className={styles.note}>Выберите доступный способ для каждого поставщика. Недоступные позиции можно изменить в составе заказа.</p>}
      {hasCdek&&<div className={styles.receiving}><CdekCityPicker label="Город получения" value={city} disabled={disabled} search={q=>api.cartDeliveryCities(cart.id,q)} onChange={value=>{setCity(value);setPoint('');}}/><DmField label="Получение"><DmDropdown value={mode} disabled={disabled} onChange={(_,data)=>{setMode(data.value);setPoint('');}}><option value="door">До двери</option><option value="point">В пункте выдачи</option></DmDropdown></DmField></div>}
      {(hasOwn||(hasCdek&&mode==='door'))&&<DmField label="Адрес получения" required><DmInput value={address} disabled={disabled} maxLength={2000} onChange={(_,data)=>setAddress(data.value)} placeholder="Город, улица, дом, помещение"/></DmField>}
      {hasCdek&&mode==='point'&&<DmField label="Пункт выдачи" required><DmDropdown value={point} disabled={disabled||pointsBusy||!points.length} onChange={(_,data)=>setPoint(data.value)}><option value="">Выберите ПВЗ</option>{points.map(x=><option key={x.code} value={x.code}>{x.address}</option>)}</DmDropdown></DmField>}
      {pointsBusy&&<LoadingState presentation="inline" label="Загружаем пункты выдачи…"/>}
      {groups.filter(x=>x.method==='PICKUP').map(group=><div key={group.key}><strong>{group.name}: самовывоз</strong>{[...new Set(availability.items.filter(x=>group.ids.includes(x.offerId)).map(x=>[x.pickupAddress,x.pickupHours].filter(Boolean).join(' · ')))].map(value=><p key={value} className={styles.note}>{value}</p>)}</div>)}
      {hasOwn&&<p className={styles.note}>Стоимость и срок своей доставки подтвердит каждый поставщик до оплаты.</p>}
      {hasCdek&&<p className={styles.note}>Отправлений: {cdekGroups.length}. Стоимость рассчитывается отдельно; даты получения могут отличаться.</p>}
      {busy&&<LoadingState presentation="inline" label="Рассчитываем отправления…"/>}
      {(quoteError||expired)&&<DmFeedback tone="warning" title={expired?'Расчёт устарел':'Доставка не рассчитана'} description={expired?'Обновите тарифы перед отправкой заказа.':quoteError} action={<DmButton disabled={disabled||busy} onClick={()=>setRecalculate(x=>x+1)}>Повторить расчёт</DmButton>}/>}
      {!expired&&!busy&&cdekGroups.map(group=>quotes[group.key]?<section key={group.key} className={styles.stack}><DmHeading inline title={group.name}/><p className={styles.note}>Отправление из {quotes[group.key].fromCityName}</p>{quotes[group.key].tariffs.length?quotes[group.key].tariffs.map(tariff=><DmButton key={tariff.code} fullWidth aria-pressed={selected[group.key]===tariff.code} disabled={disabled} onClick={()=>setSelected(value=>({...value,[group.key]:tariff.code}))}><span className={styles.tariff}><span>{tariff.name}<span className={styles.tariffTerm}>{tariff.minDays}–{tariff.maxDays} дн.</span></span><strong>{formatMoney(tariff.amountMinor,'KZT')}</strong></span></DmButton>):<p role="status">Нет тарифа для этого отправления. Измените адрес или способ получения.</p>}</section>:null)}
    </>}
  </div>;
}
