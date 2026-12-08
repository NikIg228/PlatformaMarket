import {useRef,useState} from 'react';
import {DmFeedback,DmButton,DmDialog,DmField,DmTextarea,LoadingState,formatMoney,SupplierDeliveryPlan} from '@marketplace/ui';
import type {OrderProposalsResponse,OrderProposalView} from '@marketplace/schemas';
import type {ProposalCommandInput} from './order-proposal-draft';
import styles from './order-proposal.module.css';

export function PurchaseProposalReview({proposal,data,supplier,disabled,execute,supplierName,timezone}:{proposal:OrderProposalView;data:OrderProposalsResponse;supplier:boolean;disabled:boolean;execute:(command:ProposalCommandInput)=>Promise<void>;supplierName?:string;timezone?:string}){
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[comment,setComment]=useState('');
  const lock=useRef(false);
  const trigger=useRef<HTMLButtonElement|null>(null);
  const run=async(action:'ACCEPT'|'DISCUSS'|'KEEP_DELIVERY_PLAN')=>{
    if(lock.current||disabled||!data.canAccept)return;
    if(action==='DISCUSS'&&!comment.trim()){setError('Напишите, что нужно изменить.');return;}
    lock.current=true;setBusy(true);setError(null);
    try{await execute(action==='DISCUSS'?{action,proposalId:proposal.id,expectedVersion:data.version,comment:comment.trim()}:{action,proposalId:proposal.id,expectedVersion:data.version});setOpen(false);}
    catch(cause){setError(cause instanceof Error?cause.message:'Не удалось сохранить решение. Повторите попытку.');}
    finally{lock.current=false;setBusy(false);}
  };
  const {money,proposal:content}=proposal.snapshot;
  const date=(value:string)=>new Intl.DateTimeFormat('ru-KZ',{dateStyle:'medium',timeStyle:'short'}).format(new Date(value));
  const delivery=content.delivery;
  return <section className={styles.review}>
    <strong>{supplier?'Предложение отправлено клинике':'Поставщик предложил изменения'}</strong>
    <DmButton ref={trigger} appearance={supplier?'secondary':'primary'} onClick={()=>setOpen(true)}>Посмотреть изменения</DmButton>
    <DmDialog size="wide" mobileFullscreen open={open} onClosed={()=>trigger.current?.focus()} onOpenChange={value=>{if(!lock.current)setOpen(value);}} title="Изменения заказа"
      footer={<div className={styles.line}><span>Было: {formatMoney(BigInt(proposal.previous.goodsAmountMinor)+BigInt(proposal.previous.agreed?.money.deliveryAmountMinor??'0'),money.currency)}</span><strong>К согласованию: {formatMoney(money.totalAmountMinor,money.currency)}</strong></div>}
      actions={<><DmButton disabled={busy} onClick={()=>setOpen(false)}>Закрыть</DmButton>{!supplier?<DmButton appearance="primary" disabled={busy||disabled||!data.canAccept} onClick={()=>void run('ACCEPT')}>{busy?<LoadingState presentation="inline" label="Сохраняем решение…"/>:'Принять изменения'}</DmButton>:null}</>}>
      <div className={styles.review}>
        <p>{proposal.reason}</p>
        {content.lines.map(line=>{const previous=proposal.previous.lines.find(item=>item.itemId===line.sourceItemId);return <div key={line.lineId} className={styles.line}><strong>{proposal.snapshot.lineNames[line.lineId]||previous?.name||'Товар'}</strong><span>Количество: {previous?.quantity??'0'} → {line.quantity}<br/>Цена: {previous?formatMoney(previous.unitPriceMinor,money.currency):'Новая позиция'} → {formatMoney(line.unitPriceMinor,money.currency)}{line.priceTerms&&line.priceTerms!==proposal.reason?<><br/>{line.priceTerms}</>:null}</span></div>;})}
        <h3>Доставка</h3><p>{delivery.method==='PICKUP'?`Самовывоз: ${delivery.address}`:`${delivery.origin} → ${delivery.destination}`}</p>
        {delivery.method!=='PICKUP'?<><p>{delivery.service}</p>{delivery.method==='SUPPLIER'?<p>{delivery.terms}</p>:null}</>:null}
        <p>Готовность: {date(delivery.readyAt)}</p><p>Доставка: {formatMoney(money.deliveryAmountMinor,money.currency)}</p>
        <SupplierDeliveryPlan snapshot={proposal.snapshot} supplierName={supplierName} timezone={timezone}/>
        {!supplier&&delivery.method==='SUPPLIER'&&delivery.schedule?.kind==='TWO'&&proposal.previous.agreed?<DmButton disabled={busy||disabled||!data.canAccept} onClick={()=>void run('KEEP_DELIVERY_PLAN')}>Сохранить прежний график</DmButton>:null}
        <p>Предложение действует до {date(proposal.expiresAt)}</p>
        {proposal.snapshot.deliveryValidUntil?<p>Стоимость доставки действует до {date(proposal.snapshot.deliveryValidUntil)}</p>:null}
        {content.terms&&content.terms!==proposal.reason?<p>{content.terms}</p>:null}
        {!supplier?<><DmField label="Комментарий для поставщика"><DmTextarea value={comment} maxLength={2000} disabled={busy} onChange={(_,value)=>{setComment(value.value);setError(null);}}/></DmField><DmButton disabled={busy||disabled||!data.canAccept} onClick={()=>void run('DISCUSS')}>Вернуть на обсуждение</DmButton></>:null}
        {error?<DmFeedback tone="danger" title="Решение не сохранено" description={error}/>:null}
        {!supplier&&!data.canAccept?<DmFeedback tone="warning" title="Нужны актуальные условия" description="Предложение недоступно для принятия. Обновите заказ или запросите актуальные условия у поставщика."/>:null}
      </div>
    </DmDialog>
  </section>;
}
