'use client';
import {useEffect,useRef,useState} from 'react';
import type {CartDeliveryQuote,CdekPoint} from '@marketplace/schemas';
import {DmButton,DmField,DmInput,DmDropdown,DmFeedback,LoadingState,formatMoney} from '@marketplace/ui';
import {CdekCityPicker} from './cdek-city-picker';
import {useWorkspace} from './workspace';
import styles from './purchase-delivery.module.css';
export type SelectedDelivery={quote:CartDeliveryQuote;tariffCode:number};
export function PurchaseDelivery({cartId,version,disabled,onChange}:{cartId:string;version:number;disabled:boolean;onChange:(value:SelectedDelivery|null)=>void}){
  const {api}=useWorkspace();
  const [city,setCity]=useState<{code:number;city:string}|null>(null),[destination,setDestination]=useState(''),[mode,setMode]=useState('door'),[point,setPoint]=useState(''),[points,setPoints]=useState<CdekPoint[]>([]);
  const [quote,setQuote]=useState<CartDeliveryQuote|null>(null),[selected,setSelected]=useState<number|null>(null),[previous,setPrevious]=useState<string|null>(null);
  const [busy,setBusy]=useState(false),[pointsBusy,setPointsBusy]=useState(false),[error,setError]=useState(''),[attempt,setAttempt]=useState(0),[expired,setExpired]=useState(false);
  const selectedAmount=useRef<string|null>(null),notify=useRef(onChange);notify.current=onChange;
  const cityCode=city?.code;
  const invalidate=()=>{if(selectedAmount.current)setPrevious(selectedAmount.current);selectedAmount.current=null;setSelected(null);setQuote(null);notify.current(null);};
  useEffect(()=>{let alive=true;setPoints([]);if(mode!=='point'||!cityCode){setPointsBusy(false);return;}setPointsBusy(true);setError('');void api.cartDeliveryPoints(cartId,cityCode).then(value=>{if(alive){setPoints(value);if(!value.length)setError('В этом городе нет доступных ПВЗ. Выберите доставку до двери.');}}).catch(()=>{if(alive)setError('Не удалось загрузить ПВЗ. Повторите расчёт.');}).finally(()=>{if(alive)setPointsBusy(false);});return()=>{alive=false;};},[api,cartId,cityCode,mode,attempt]);
  useEffect(()=>{
    let alive=true;invalidate();setExpired(false);setError('');
    if(!cityCode||destination.trim().length<5||(mode==='point'&&!point)||disabled){setBusy(false);return;}
    setBusy(true);
    const timer=setTimeout(()=>{void api.cartDeliveryQuote(cartId,{expectedVersion:version,toCityCode:cityCode,destination:destination.trim(),...(mode==='point'?{deliveryPoint:point}:{})}).then(result=>{if(alive)setQuote(result);}).catch(cause=>{if(alive)setError(cause instanceof Error?cause.message:'Не удалось рассчитать доставку. Повторите попытку.');}).finally(()=>{if(alive)setBusy(false);});},700);
    return()=>{alive=false;clearTimeout(timer);};
  },[api,cartId,version,cityCode,destination,mode,point,disabled,attempt]);
  useEffect(()=>{if(!quote)return;const timer=setTimeout(()=>{setExpired(true);setSelected(null);notify.current(null);},Math.max(0,Date.parse(quote.expiresAt)-Date.now()));return()=>clearTimeout(timer);},[quote]);
  useEffect(()=>()=>notify.current(null),[]);
  const choose=(tariffCode:number)=>{if(!quote||disabled||Date.parse(quote.expiresAt)<=Date.now())return;setSelected(tariffCode);selectedAmount.current=quote.tariffs.find(x=>x.code===tariffCode)?.amountMinor??null;onChange({quote,tariffCode});};
  return <div className={styles.stack}>
    <div className={styles.receiving}>
    <CdekCityPicker label="Город получения" value={city} disabled={disabled} search={query=>api.cartDeliveryCities(cartId,query)} onChange={value=>{invalidate();setCity(value);setPoint('');setDestination('');}}/>
    <DmField label="Получение"><DmDropdown value={mode} disabled={disabled} onChange={(_,data)=>{invalidate();setMode(data.value);setPoint('');setDestination('');}}><option value="door">До двери</option><option value="point">В пункте выдачи</option></DmDropdown></DmField>
    </div>
    {mode==='door'?<DmField label="Адрес получения" required><DmInput value={destination} disabled={disabled} maxLength={2000} placeholder="Улица, дом, помещение" onChange={(_,data)=>{invalidate();setDestination(data.value);}}/></DmField>:<DmField label="Пункт выдачи" required><DmDropdown value={point} disabled={disabled||pointsBusy||!points.length} onChange={(_,data)=>{invalidate();setPoint(data.value);setDestination(points.find(x=>x.code===data.value)?.address??'');}}><option value="">Выберите ПВЗ</option>{points.map(x=><option key={x.code} value={x.code}>{x.address}</option>)}</DmDropdown></DmField>}
    {pointsBusy&&<LoadingState presentation="inline" label="Загружаем пункты выдачи…"/>}
    {busy&&<LoadingState presentation="inline" label="Пересчитываем доставку…"/>}
    {error&&<DmFeedback tone="warning" title="Доставка не рассчитана" description={error}/>}
    {expired&&<DmFeedback tone="warning" title="Расчёт устарел" description="Пересчитайте доставку перед отправкой заказа."/>}
    {(error||expired)&&<DmButton disabled={disabled||busy} onClick={()=>setAttempt(x=>x+1)}>Пересчитать доставку</DmButton>}
    {quote&&!expired&&!busy&&<>
      <div className={styles.total}><strong>Тариф</strong><DmButton appearance="subtle" layout="inline" disabled={disabled} onClick={()=>setAttempt(x=>x+1)}>Пересчитать</DmButton></div>
      {!quote.tariffs.length?<DmFeedback tone="warning" title="Нет тарифов" description="СДЭК не вернул тарифы для выбранного маршрута и способа получения. Измените условия доставки."/>:<div className={styles.tariffs} aria-label="Тарифы СДЭК">{quote.tariffs.map(tariff=><div key={tariff.code} className={styles.stack}>
        <DmButton fullWidth disabled={disabled} aria-pressed={selected===tariff.code} onClick={()=>choose(tariff.code)}><span className={styles.tariff}><span>{tariff.name}<span className={styles.tariffTerm}>{tariff.minDays}–{tariff.maxDays} дн.</span></span><strong>{formatMoney(tariff.amountMinor,'KZT')}</strong></span></DmButton>
      </div>)}</div>}
      {previous&&selected!==null&&quote.tariffs.find(x=>x.code===selected)?.amountMinor!==previous&&<p role="status" className={styles.note}>Предыдущая доставка: {formatMoney(previous,'KZT')}. Выбран новый тариф.</p>}
      {previous&&selected===null&&<p role="status" className={styles.note}>Предыдущая доставка: {formatMoney(previous,'KZT')}. Выберите актуальный тариф.</p>}
    </>}
  </div>;
}
