'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {DeliveryChoice,SupplierDeliveryPolicy,SupplierDeliveryPolicyResult,SupplierDeliveryReadiness} from '@marketplace/schemas';
import {DmButton,DmCheckbox,DmField,DmHeading,DmDisclosureSummary,DmTable,DmTextarea,ErrorState,LoadingState,usePermissions,useUnsavedChanges,useSaveToast} from '@marketplace/ui';
import {useWorkspace} from './workspace';
import styles from './account-settings.module.css';
const labels:Record<DeliveryChoice,string>={PICKUP:'Самовывоз',SUPPLIER:'Доставка поставщика',CDEK:'СДЭК'};
const empty:SupplierDeliveryPolicy={methods:[],pickupHours:'',supplierTerms:''};
export function SettingsDelivery({onDirtyChange}:{onDirtyChange:(dirty:boolean)=>void}){
  const {api}=useWorkspace(),has=usePermissions(),notify=useSaveToast();
  const [saved,setSaved]=useState<SupplierDeliveryPolicyResult|null>(null),[draft,setDraft]=useState(empty),[readiness,setReadiness]=useState<SupplierDeliveryReadiness|null>(null);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[onlyProblems,setOnlyProblems]=useState(true),[page,setPage]=useState(0);
  const lock=useRef(false);
  const dirty=Boolean(saved&&JSON.stringify(draft)!==JSON.stringify(saved.policy??empty));
  useUnsavedChanges(dirty||busy);
  useEffect(()=>{onDirtyChange(dirty||busy);return()=>onDirtyChange(false);},[dirty,busy,onDirtyChange]);
  const load=useCallback(async()=>{setLoading(true);setError('');try{const [settings,items]=await Promise.all([api.supplierDeliverySettings(),api.supplierDeliveryReadiness()]);setSaved(settings);setDraft(settings.policy??empty);setReadiness(items);}catch(cause){setError(cause instanceof Error?cause.message:'Не удалось загрузить доставку.');}finally{setLoading(false);}},[api]);
  useEffect(()=>{void load();},[load]);
  async function save(){if(lock.current||!saved)return;lock.current=true;setBusy(true);setError('');try{
    const result=await api.saveSupplierDeliverySettings({expectedVersion:saved.version,policy:draft});setSaved(result);notify('Настройки доставки сохранены');
    setReadiness(await api.supplierDeliveryReadiness());
  }catch(cause){setError(cause instanceof Error?cause.message:'Не удалось сохранить доставку.');}finally{lock.current=false;setBusy(false);}}
  const items=(readiness?.items??[]).filter(item=>!onlyProblems||!item.methods.includes('CDEK'));
  useEffect(()=>{setPage(value=>Math.min(value,Math.max(0,Math.ceil(items.length/20)-1)));},[items.length]);
  return <section className={styles.page} aria-label="Отгрузка и доставка">
    <DmHeading title="Отгрузка и доставка"/><p className={styles.muted}>Способы действуют для всех складов поставщика.</p>
    {loading&&<LoadingState label="Загружаем способы доставки…"/>}
    {error&&<ErrorState description={error} action={!dirty?<DmButton onClick={()=>void load()}>Обновить</DmButton>:undefined}/>}
    {saved&&<form className={styles.page} onSubmit={event=>{event.preventDefault();void save();}}>
      {!saved.policy&&<p className={styles.muted}>Выберите способы получения. До сохранения действуют индивидуальные настройки предложений.</p>}
      <DmCheckbox label="Яндекс Доставка" checked={draft.yandexEnabled??false} disabled={busy||!has('delivery.manage')} onChange={(_,data)=>setDraft(value=>({...value,yandexEnabled:Boolean(data.checked)}))}/>
      <div className={styles.page}>{(Object.keys(labels) as DeliveryChoice[]).map(method=><DmCheckbox key={method} label={labels[method]} checked={draft.methods.includes(method)} disabled={busy||!has('delivery.manage')} onChange={(_,data)=>setDraft(value=>({...value,methods:data.checked?[...value.methods,method]:value.methods.filter(x=>x!==method)}))}/>)}</div>
      {(draft.methods.includes('PICKUP')||draft.methods.includes('SUPPLIER'))&&<div className={styles.page}>
        {draft.methods.includes('PICKUP')&&<DmField label="Часы и условия самовывоза"><DmTextarea value={draft.pickupHours} maxLength={500} disabled={busy||!has('delivery.manage')} onChange={(_,data)=>setDraft(value=>({...value,pickupHours:data.value}))}/></DmField>}
        {draft.methods.includes('SUPPLIER')&&<DmField label="Территория и условия вашей доставки"><DmTextarea value={draft.supplierTerms} maxLength={2000} disabled={busy||!has('delivery.manage')} onChange={(_,data)=>setDraft(value=>({...value,supplierTerms:data.value}))}/></DmField>}
      </div>}
      {!draft.methods.length&&!draft.yandexEnabled&&<p role="status">После сохранения все способы получения будут отключены для новых заказов.</p>}
      <div className={styles.actions}><DmButton appearance="primary" type="submit" disabled={busy||loading||!has('delivery.manage')||(!dirty&&saved.policy!==null)}>Сохранить способы доставки</DmButton></div>
      {busy&&<LoadingState presentation="inline" label="Сохраняем доставку…"/>}
    </form>}
    <details><DmDisclosureSummary>Настроить перевозчиков</DmDisclosureSummary><div className={styles.page}><p>Адрес забора и контакт берутся из выбранного склада отправления заказа.</p><p>СДЭК: укажите упаковку и город отправления в товарах. Яндекс Доставка: для расчёта нужна проверенная точка склада; одного включения недостаточно.</p>{readiness&&<section aria-label="Готовность товаров к доставке">
      <div className={styles.toolbar}><h3>СДЭК: готовы {readiness.ready} из {readiness.total}</h3><DmCheckbox checked={onlyProblems} label="Требуют заполнения" onChange={(_,data)=>{setOnlyProblems(Boolean(data.checked));setPage(0);}}/></div>
      {!items.length?<p>Нет товаров, требующих заполнения.</p>:<DmTable caption="Готовность предложений к доставке" columns={[{key:'name',label:'Товар'},{key:'status',label:'Доставка'},{key:'action',label:'Действие'}]}>{items.slice(page*20,page*20+20).map(item=><tr key={item.offerId}><td data-label="Товар">{item.name}</td><td data-label="Доставка">{item.cdekReason??'Готов к расчёту'}<p className={styles.muted}>{item.methods.map(x=>labels[x]).join(' · ')||'Нет способов получения'}</p></td><td data-label="Действие"><DmButton as="a" href={`/supplier/products?offer=${item.offerId}`} disabled={dirty||busy}>Настроить</DmButton></td></tr>)}</DmTable>}
      {items.length>20&&<div className={styles.pagination}><DmButton disabled={!page} onClick={()=>setPage(x=>x-1)}>Назад</DmButton><span>{page+1} / {Math.ceil(items.length/20)}</span><DmButton disabled={(page+1)*20>=items.length} onClick={()=>setPage(x=>x+1)}>Далее</DmButton></div>}
    </section>}</div></details>
  </section>;
}
