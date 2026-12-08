import type {OrderProposalDraft} from '@marketplace/schemas';
import {deliveryMinor} from './order-proposal-draft';
export type DeliveryDraft={method:'PICKUP'|'SUPPLIER'|'CDEK';address:string;origin:string;ready:string;amount:string;validUntil:string;terms:string;service:string;weight:string;length:string;width:string;height:string;
  twoTrips?:boolean;secondReady?:string;secondAmount?:string;firstQuantities?:Record<string,string>};

export function deliveryDraftTotal(draft:DeliveryDraft) {
  const first=deliveryMinor(draft.amount), second=draft.twoTrips?deliveryMinor(draft.secondAmount??''):'0';
  return first===null||second===null?null:(BigInt(first)+BigInt(second)).toString();
}
export function deliveryDraftFromProposal(delivery:OrderProposalDraft['delivery']):DeliveryDraft {
  const local=(iso:string)=>{const date=new Date(iso);return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);};
  const parcel=delivery.method==='PICKUP'?null:delivery.parcels[0];
  const schedule=delivery.method==='SUPPLIER'&&delivery.schedule?.kind==='TWO'?delivery.schedule:null;
  const money=(amount:string)=>{const minor=BigInt(amount),scale=BigInt(100);return `${minor/scale}.${(minor%scale).toString().padStart(2,'0')}`;};
  return {method:delivery.method==='PICKUP'?'PICKUP':delivery.method==='PLATFORMA'?'CDEK':'SUPPLIER',address:delivery.method==='PICKUP'?delivery.address:delivery.destination,
    origin:delivery.method==='PICKUP'?'':delivery.origin,ready:local(delivery.readyAt),amount:money(delivery.method==='SUPPLIER'?schedule?.firstAmountMinor??delivery.amountMinor:'0'),
    twoTrips:Boolean(schedule),secondReady:schedule?local(schedule.secondReadyAt):'',secondAmount:schedule?money(schedule.secondAmountMinor):'',
    firstQuantities:schedule?Object.fromEntries(schedule.first.map(line=>[line.lineId,line.quantity])):{},
    validUntil:delivery.method==='SUPPLIER'?local(delivery.validUntil):'',terms:delivery.method==='SUPPLIER'?delivery.terms:'',service:delivery.method==='PICKUP'?'':delivery.service,
    weight:String(parcel?.weightGrams??''),length:String(parcel?.lengthMm??''),width:String(parcel?.widthMm??''),height:String(parcel?.heightMm??'')};
}
export function proposalDelivery(value:DeliveryDraft):OrderProposalDraft['delivery'] {
  if(value.method==='CDEK')throw new Error('Для СДЭК ещё не подтверждена окончательная стоимость. Сохранённый расчёт не открывает оплату. Альтернативный способ нужно явно согласовать с клиникой.');
  if(!value.ready || !Number.isFinite(Date.parse(value.ready)))throw new Error('Укажите дату и время готовности заказа.');
  const readyAt=new Date(value.ready).toISOString();
  if(value.method==='PICKUP')return {method:'PICKUP',address:value.address,readyAt};
  const amountMinor=deliveryDraftTotal(value);
  if(amountMinor===null)throw new Error('Укажите окончательную стоимость доставки, включая налоги. Для бесплатной доставки укажите 0.');
  if(!value.validUntil || !Number.isFinite(Date.parse(value.validUntil)) || Date.parse(value.validUntil)<=Date.now())throw new Error('Укажите будущий срок действия стоимости доставки.');
  if(value.twoTrips&&(!value.secondReady||!Number.isFinite(Date.parse(value.secondReady))))throw new Error('Укажите дату и время второго выезда.');
  const schedule:Extract<OrderProposalDraft['delivery'],{method:'SUPPLIER'}>['schedule']=value.twoTrips?{
    kind:'TWO',firstAmountMinor:deliveryMinor(value.amount)!,secondAmountMinor:deliveryMinor(value.secondAmount??'')!,secondReadyAt:new Date(value.secondReady!).toISOString(),
    first:Object.entries(value.firstQuantities??{}).flatMap(([lineId,raw])=>{const quantity=raw.trim().replace(',','.');return quantity&&quantity!=='0'?[{lineId,quantity}]:[];}),
  }:{kind:'ONE'};
  return {method:'SUPPLIER',origin:value.origin,destination:value.address,service:value.service,additionalServices:[],
    parcels:[{weightGrams:Number(value.weight),lengthMm:Number(value.length),widthMm:Number(value.width),heightMm:Number(value.height)}],
    readyAt,amountMinor,terms:value.terms,validUntil:new Date(value.validUntil).toISOString(),schedule};
}
