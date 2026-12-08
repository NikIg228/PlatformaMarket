import {useState} from 'react';
import {DmButton,DmCalendar,DmField,DmInput} from '@marketplace/ui';
import {formatTimeInput} from './calendar-draft';

export function ProposalDateTime({label,value,onChange,disabled}:{label:string;value:string;onChange:(value:string)=>void;disabled:boolean}){
  const [open,setOpen]=useState(false);
  const [day='',time='']=value.split('T');
  const today=new Intl.DateTimeFormat('en-CA').format(new Date());
  return <div>
    <DmField label={label} required>
      <DmButton disabled={disabled} aria-label={`${label}: дата`} aria-expanded={open} onClick={()=>setOpen(!open)}>
        {day?new Intl.DateTimeFormat('ru',{dateStyle:'medium'}).format(new Date(`${day}T12:00:00`)):'Выбрать дату'}
      </DmButton>
    </DmField>
    {open?<DmCalendar value={day||today} min={today} max="9999-12-31" disabled={disabled} onChange={date=>{onChange(`${date}T${time}`);setOpen(false);}}/>:null}
    <DmField label={`${label}: время`} required>
      <DmInput value={time} placeholder="ЧЧ:ММ" maxLength={5} disabled={disabled} onChange={(_,data)=>onChange(`${day}T${formatTimeInput(data.value)}`)}/>
    </DmField>
  </div>;
}
