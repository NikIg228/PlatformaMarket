import {DmField,DmInput,DmDropdown,DmFeedback,DmTextarea} from '@marketplace/ui';
import type {DeliveryDraft} from './order-proposal-delivery-model';
export {proposalDelivery,type DeliveryDraft} from './order-proposal-delivery-model';

import styles from './order-proposal.module.css';
import {ProposalDateTime} from './proposal-datetime';
import type {SupplierOrderResponse} from '@marketplace/schemas';

export function ProposalDeliveryFields({value,onChange,disabled,items}:{value:DeliveryDraft;onChange:(value:DeliveryDraft)=>void;disabled:boolean;items:SupplierOrderResponse['items']}){
  const field=(name:Exclude<keyof DeliveryDraft,'firstQuantities'|'twoTrips'>,label:string,type:'text'|'number'|'datetime-local'='text')=><DmField label={label} required><DmInput type={type} value={value[name]??''} disabled={disabled} onChange={(_,data)=>onChange({...value,[name]:data.value})}/></DmField>;
  return <section className={styles.fields} aria-label="Условия доставки предложения">
    <h3>Доставка</h3>
    <DmField label="Способ доставки"><DmDropdown value={value.method} disabled={disabled} onChange={(_,data)=>onChange({...value,method:data.value as DeliveryDraft['method']})}><option value="SUPPLIER">Доставка поставщика</option><option value="PICKUP">Самовывоз</option><option value="CDEK">СДЭК</option></DmDropdown></DmField>
    {value.method==='CDEK'&&<DmFeedback tone="warning" title="Требуется окончательная стоимость доставки" description="Предварительный расчёт СДЭК сохранён в заказе. Подтверждение и оплата доступны после обеспечения окончательной цены. Другой способ требует согласия клиники."/>}
    {value.method!=='CDEK'&&field('address',value.method==='PICKUP'?'Адрес самовывоза':'Адрес доставки')}
    <ProposalDateTime label={`${value.method==='SUPPLIER'?'Дата первого выезда':'Готовность заказа'} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`} value={value.ready} disabled={disabled} onChange={ready=>onChange({...value,ready})}/>
    {value.method==='SUPPLIER'?<>
      {field('origin','Адрес отправления')}{field('service','Служба или способ доставки')}
      <DmField label="График доставки"><DmDropdown value={value.twoTrips?'TWO':'ONE'} disabled={disabled} onChange={(_,data)=>onChange({...value,twoTrips:data.value==='TWO'})}><option value="ONE">Один выезд</option><option value="TWO">Два выезда</option></DmDropdown></DmField>
      {field('amount',value.twoTrips?'Стоимость первого выезда, ₸':'Стоимость доставки с налогами, ₸')}
      {value.twoTrips?<>
        <ProposalDateTime label={`Дата второго выезда (${Intl.DateTimeFormat().resolvedOptions().timeZone})`} value={value.secondReady??''} disabled={disabled} onChange={secondReady=>onChange({...value,secondReady})}/>
        {field('secondAmount','Стоимость второго выезда, ₸')}
        <p>Укажите количества на первый выезд. Остаток согласованного состава относится ко второму.</p>
        {items.map((item,index)=><DmField key={item.id} label={`Первый выезд · ${item.offer?.productVariant.product.canonicalName??`Позиция ${index+1}`}`}><DmInput disabled={disabled} inputMode="decimal" value={value.firstQuantities?.[item.id]??''} onChange={(_,data)=>onChange({...value,firstQuantities:{...value.firstQuantities,[item.id]:data.value}})}/></DmField>)}
      </>:null}
      <ProposalDateTime label={`Стоимость действует до (${Intl.DateTimeFormat().resolvedOptions().timeZone})`} value={value.validUntil} disabled={disabled} onChange={validUntil=>onChange({...value,validUntil})}/>
      <DmField label="Срок и условия доставки" required><DmTextarea value={value.terms} disabled={disabled} onChange={(_,data)=>onChange({...value,terms:data.value})}/></DmField>
      <div className={styles.parcel}>{field('weight','Вес, г','number')}{field('length','Длина, мм','number')}{field('width','Ширина, мм','number')}{field('height','Высота, мм','number')}</div>
      <p>Для платной доставки используются подтверждённые налоговые настройки поставщика.</p>
    </>:null}
  </section>;
}
