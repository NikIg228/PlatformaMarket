'use client';
import {useEffect,useRef,useState} from 'react';
import {Option} from '@fluentui/react-components';
import type {CdekCities} from '@marketplace/schemas';
import {DmButton,DmField,DmCombobox,LoadingState} from '@marketplace/ui';
import styles from './purchase-delivery.module.css';
export function CdekCityPicker({label,value,search,onChange,disabled=false}:{label:string;value:{code:number;city:string}|null;search:(query:string)=>Promise<CdekCities>;onChange:(city:{code:number;city:string}|null)=>void;disabled?:boolean}){
  const [query,setQuery]=useState(value?.city??''),[cities,setCities]=useState<CdekCities>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
  const searchRef=useRef(search);searchRef.current=search;
  const [open,setOpen]=useState(false);
  const generation=useRef(0);
  useEffect(()=>{if(value)setQuery(value.city);},[value?.code,value?.city]);
  useEffect(()=>{
    const current=++generation.current;setCities([]);setError('');
    if(disabled||value||query.trim().length<2){setBusy(false);return;}
    setBusy(true);
    const timer=setTimeout(()=>{void searchRef.current(query.trim()).then(result=>{if(current===generation.current){setCities(result);if(!result.length)setError('Город не найден. Проверьте название.');}}).catch(()=>{if(current===generation.current)setError('Не удалось найти город. Повторите поиск.');}).finally(()=>{if(current===generation.current)setBusy(false);});},350);
    return()=>{generation.current++;clearTimeout(timer);};
  },[query,value?.code,disabled,attempt]);
  return <div className={styles.stack}><DmField label={label} required validationMessage={error||undefined} validationState={error?'error':'none'}>
    <DmCombobox aria-label={label} open={open&&cities.length>0} onOpenChange={(_,data)=>setOpen(data.open)} value={value?.city??query} selectedOptions={value?[String(value.code)]:[]} disabled={disabled} placeholder="Начните вводить город" style={{minWidth:0,width:'100%'}} positioning={{position:'below',align:'start',matchTargetSize:'width',autoSize:'height'}}
      onChange={event=>{generation.current++;setQuery(event.target.value);setCities([]);setOpen(true);onChange(null);}}
      onOptionSelect={(_,data)=>{const city=cities.find(item=>String(item.code)===data.optionValue);if(city){generation.current++;setQuery(city.city);setBusy(false);setOpen(false);onChange(city);}}}>
      {cities.map(city=><Option key={city.code} value={String(city.code)} text={city.city}>{city.city}{city.region?` · ${city.region}`:''}</Option>)}
    </DmCombobox></DmField>
    {busy&&<LoadingState presentation="inline" label="Ищем город…"/>}
    {error.startsWith('Не удалось')&&<DmButton appearance="subtle" disabled={disabled} onClick={()=>setAttempt(x=>x+1)}>Повторить поиск</DmButton>}
  </div>;
}
