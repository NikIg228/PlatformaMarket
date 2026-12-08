'use client';
import {useEffect,useRef,useState} from 'react';
import {shippingPackageSchema,type ShippingPackageResult,type SupplierWarehouseList} from '@marketplace/schemas';
import {DmButton,DmCheckbox,DmField,DmInput,DmSelect,DmFeedback,LoadingState} from '@marketplace/ui';
import {useWorkspace} from './workspace';
import {CdekCityPicker} from './cdek-city-picker';
import {EditorActions,useEditorGuard,type OfferEditorProps} from './offer-editor-shared';
import styles from './purchase-delivery.module.css';
const physical={unitsPerPackage:'Единиц продажи в коробке',weight:'Вес брутто, г',length:'Длина, см',width:'Ширина, см',height:'Высота, см'};
export function OfferShippingEditor(props:OfferEditorProps){
  const {api,organizationId}=useWorkspace();
  const [current,setCurrent]=useState<ShippingPackageResult|null>(null),[warehouses,setWarehouses]=useState<SupplierWarehouseList>([]),[warehouseId,setWarehouseId]=useState(''),[city,setCity]=useState<{code:number;city:string}|null>(null);
  const [values,setValues]=useState<Record<string,string>>({}),[dirty,setDirty]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[attempt,setAttempt]=useState(0),[conflict,setConflict]=useState(false);
  const [alternatives,setAlternatives]=useState<Record<string,string>[]>([]),[enabled,setEnabled]=useState(true);
  const lock=useRef(false);useEditorGuard(props,dirty,busy);
  useEffect(()=>{let alive=true;setCurrent(null);setError('');void Promise.all([api.shippingPackage(props.offer.id),api.listSupplierWarehouses(organizationId)]).then(([result,stores])=>{if(!alive)return;setCurrent(result);setWarehouses(stores);setWarehouseId(result.package?.warehouseId??'');setCity(result.package?{code:result.package.fromCityCode,city:result.package.fromCityName}:null);setValues(Object.fromEntries(Object.keys(physical).map(key=>[key,result.package?String(result.package[key as keyof typeof physical]):''])));setDirty(false);setConflict(false);}).catch(cause=>{if(alive)setError(cause instanceof Error?cause.message:'Не удалось загрузить упаковку.');});return()=>{alive=false;};},[api,organizationId,props.offer.id,attempt]);
  useEffect(()=>{setAlternatives((current?.package?.alternatives??[]).map(box=>Object.fromEntries(Object.keys(physical).map(key=>[key,String(box[key as keyof typeof physical])]))));setEnabled(current?.package?.enabled!==false);},[current]);
  const numeric=(box:Record<string,string>)=>Object.fromEntries(Object.keys(physical).map(key=>[key,Number(box[key])]));
  const parsed=shippingPackageSchema.safeParse({warehouseId,fromCityCode:city?.code,fromCityName:city?.city,...numeric(values),alternatives:alternatives.map(numeric),enabled});
  const save=async()=>{if(!current||!parsed.success||lock.current||conflict)return;lock.current=true;setBusy(true);setError('');try{await api.saveShippingPackage(props.offer.id,{expectedVersion:current.version,package:parsed.data});setDirty(false);await props.onSaved('Транспортная упаковка сохранена. Новые расчёты используют эти данные.');}catch(cause){setError(cause instanceof Error?cause.message:'Не удалось сохранить упаковку.');setConflict(true);}finally{lock.current=false;setBusy(false);}};
  return <div className={styles.stack}>
    {error&&<DmFeedback tone="danger" title="Упаковка" description={error}/>}
    {(!current&&!error)&&<LoadingState label="Загружаем транспортную упаковку…"/>}
    {error&&<DmButton disabled={busy} onClick={()=>{if(!dirty||window.confirm('Загрузить сохранённую упаковку? Несохранённые изменения будут потеряны.'))setAttempt(x=>x+1);}}>Загрузить сохранённые данные</DmButton>}
    {current&&<><DmCheckbox label="Доставка перевозчиком" checked={enabled} disabled={busy} onChange={(_,data)=>{setEnabled(data.checked===true);setDirty(true);}}/><p className={styles.note}>Укажите коробки для целого количества единиц продажи. Остаток упакуем в меньшую коробку. Размеры и вес включают упаковку.</p>
      <DmField label="Склад отправления" required><DmSelect disabled={busy} value={warehouseId} onChange={(_,data)=>{setWarehouseId(data.value);setDirty(true);}}><option value="">Выберите склад</option>{warehouses.filter(x=>x.status==='ACTIVE').map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</DmSelect></DmField>
      <p className={styles.note}>{warehouses.find(x=>x.id===warehouseId)?.addressLine??'Укажите адрес склада в настройках поставщика.'}</p>
      <CdekCityPicker label="Город отправления" value={city} disabled={busy} search={query=>api.shippingCities(props.offer.id,query)} onChange={value=>{setCity(value);setDirty(true);}}/>
      <div className={styles.dimensions}>{Object.entries(physical).map(([key,label])=><DmField key={key} label={label} required><DmInput type="number" min={1} max={key==='weight'?100000:key==='unitsPerPackage'?100:300} step={1} value={values[key]??''} disabled={busy} onChange={(_,data)=>{setValues(old=>({...old,[key]:data.value}));setDirty(true);}}/></DmField>)}</div>
      {alternatives.map((box,index)=><section key={index} className={styles.stack} aria-label={`Упаковка ${index+2}`}><div className={styles.total}><strong>Упаковка {index+2}</strong><DmButton disabled={busy} aria-label={`Удалить упаковку ${index+2}`} appearance="subtle" onClick={()=>{setAlternatives(old=>old.filter((_,i)=>i!==index));setDirty(true);}}>Удалить</DmButton></div><div className={styles.dimensions}>{Object.entries(physical).map(([key,label])=><DmField key={key} label={label} required><DmInput type="number" min={1} max={key==='weight'?100000:key==='unitsPerPackage'?100:300} step={1} value={box[key]??''} disabled={busy} onChange={(_,data)=>{setAlternatives(old=>old.map((entry,i)=>i===index?{...entry,[key]:data.value}:entry));setDirty(true);}}/></DmField>)}</div></section>)}
      <DmButton disabled={busy||alternatives.length>=9} onClick={()=>{setAlternatives(old=>[...old,{}]);setDirty(true);}}>Добавить упаковку</DmButton>
      {dirty&&!parsed.success&&<p role="status" className={styles.note}>Заполните все поля положительными целыми числами. До 100 единиц, 100 кг и 300 см на сторону. Количество единиц в разных упаковках не должно повторяться.</p>}
    </>}
    {busy&&<LoadingState presentation="inline" label="Сохраняем упаковку…"/>}
    <EditorActions host={props.footer}><DmButton disabled={busy} onClick={props.onCancel}>Отмена</DmButton><DmButton appearance="primary" disabled={!current||!dirty||!parsed.success||busy||conflict} onClick={()=>void save()}>Сохранить</DmButton></EditorActions>
  </div>;
}
