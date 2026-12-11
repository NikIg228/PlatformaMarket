import {useCallback,useRef,useState} from 'react';
import {ZodError} from 'zod';
import {ActionFeedback,DmButton,DmFeedback,DmHeading,LoadingState,formatMoney} from '@marketplace/ui';
import type {SupplierOrderResponse,OrderWorkflowResponse} from '@marketplace/schemas';
import {OrderConfirmationPanel,type ConfirmableOrder} from '../../../supplier-web/app/order-confirmation-panel';
import {loadConfirmationStock} from '../../../supplier-web/app/order-confirmation-stock';
import {useWorkspace} from './workspace';
import {useResource} from './use-resource';
import {proposalFromDecisions,type ProposalCommandInput} from './order-proposal-draft';
import {ProposalDeliveryFields,proposalDelivery,type DeliveryDraft} from './order-proposal-delivery';
import {PurchaseProposalReview} from './purchase-proposal-review';
import {deliveryDraftFromProposal,deliveryDraftTotal} from './order-proposal-delivery-model';
import {hasExpiredOrderProposal} from './purchase-payment-model';
import styles from './order-proposal.module.css';

export function PurchaseConfirmation({order,events,supplier,refresh,revalidation=false,compact=false,latePayment=false}:{order:SupplierOrderResponse;events:OrderWorkflowResponse['events'];supplier:boolean;refresh:()=>Promise<void>;revalidation?:boolean;compact?:boolean;latePayment?:boolean}){
  const {api}=useWorkspace();
  const load=useCallback(()=>api.getOrderProposals(order.id),[api,order.id,order.version]);
  const resource=useResource(load,{intervalMs:15000,retainDataOnChange:true});
  const retry=useRef<{signature:string;key:string}|null>(null);
  const [editTerms,setEditTerms]=useState(false);
  const [reminding,setReminding]=useState(false),[reminderError,setReminderError]=useState('');
  const reminderLock=useRef(false);
  const [deliveryEdit,setDelivery]=useState<DeliveryDraft|null>(null);
  const loadStock=useCallback((target:ConfirmableOrder)=>loadConfirmationStock(api,target),[api]);
  const execute=async(command:ProposalCommandInput)=>{
    const signature=JSON.stringify(command);
    if(retry.current?.signature!==signature)retry.current={signature,key:crypto.randomUUID()};
    await api.executeOrderProposal(order.id,{...command,idempotencyKey:retry.current.key});
    await resource.refreshAfterWrite();await refresh();
  };
  if(!resource.data)return resource.error?<ActionFeedback tone="error" description={resource.error} action={<DmButton onClick={()=>void resource.refresh()}>Повторить</DmButton>}/>:<LoadingState label="Загружаем условия заказа…"/>;
  const data=resource.data;
  const delivery=deliveryEdit??(data.agreed?deliveryDraftFromProposal(data.agreed.proposal.delivery):{method:order.deliveryRequest?.method==='PICKUP'?'PICKUP':order.deliveryRequest?.method==='CDEK_SANDBOX'?'CDEK':'SUPPLIER',address:order.deliveryRequest?.method==='SUPPLIER'?order.deliveryRequest.address:'',origin:'',ready:'',amount:'',validUntil:'',terms:'',service:'',weight:'',length:'',width:'',height:''} as DeliveryDraft);
  const pending=data.proposals.find(item=>item.status==='PENDING');
  const expiredProposal=hasExpiredOrderProposal(data);
  const discussion=[...events].filter(event=>event.action==='PROPOSAL_DISCUSS').sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];
  const comment=typeof discussion?.details.comment==='string'?discussion.details.comment:null;
  const agreed=data.state==='AGREED'?data.agreed:null;
  const deliveryTerms=agreed?.proposal.delivery;
  const needsProposal=latePayment||expiredProposal||!data.agreed||editTerms||Boolean(data.agreed.deliveryValidUntil&&Date.parse(data.agreed.deliveryValidUntil)<=Date.parse(data.serverNow));
  return <>
    {resource.error?<ActionFeedback tone="error" description="Условия не обновлены. Повторите загрузку перед решением." action={<DmButton onClick={()=>void resource.refresh()}>Повторить</DmButton>}/>:null}
    {!compact&&agreed&&deliveryTerms?<section className={styles.review} aria-label="Согласованные условия доставки">
      <DmHeading title="Доставка"/>
      <p>{deliveryTerms.method==='PICKUP'?'Самовывоз':deliveryTerms.method==='SUPPLIER'?'Доставка поставщика':'Доставка Market'}</p>
      <p>{deliveryTerms.method==='PICKUP'?deliveryTerms.address:deliveryTerms.destination}</p>
      <p>Готовность: {new Intl.DateTimeFormat('ru-KZ',{dateStyle:'medium',timeStyle:'short',timeZone:order.responseCalendar?.calendar.timezone}).format(new Date(deliveryTerms.readyAt))}</p>
      <p>Доставка: {formatMoney(agreed.money.deliveryAmountMinor,agreed.money.currency)}</p>
      <strong>Итого с доставкой: {formatMoney(agreed.money.totalAmountMinor,agreed.money.currency)}</strong>
    </section>:null}
    {pending?<PurchaseProposalReview proposal={pending} data={data} supplier={supplier} disabled={Boolean(resource.error)} execute={execute} supplierName={order.supplier?.displayName} timezone={order.responseCalendar?.calendar.timezone}/>:null}
    {!supplier&&compact&&!pending&&data.canRequestChange?<>
      {data.requests.some(request=>request.status==='OPEN')?<p role="status">Запрос поставщику отправлен. Ожидаем ответ.</p>:<DmButton disabled={reminding||Boolean(resource.error)} onClick={async()=>{
        if(reminderLock.current)return;reminderLock.current=true;setReminding(true);setReminderError('');
        try{await execute({action:'REQUEST_CHANGE',expectedVersion:data.version,comment:'Просим подтвердить актуальность наличия и условий доставки перед оплатой.'});}
        catch(cause){setReminderError(cause instanceof Error?cause.message:'Не удалось отправить запрос. Повторите попытку.');}
        finally{reminderLock.current=false;setReminding(false);}
      }}>{reminding?<LoadingState presentation="inline" label="Отправляем напоминание…"/>:'Напомнить поставщику'}</DmButton>}
      {reminderError?<ActionFeedback tone="error" description={reminderError}/>:null}
    </>:null}
    {!compact&&data.state==='REVIEW_REQUIRED'&&!pending?<DmFeedback tone="warning" title={expiredProposal?'Срок предложения истёк':revalidation?'Требуется актуализация':'Условия возвращены на обсуждение'} description={expiredProposal?(supplier?'Заказ сохранён. Проверьте наличие и опубликуйте новое предложение.':'Заказ сохранён. Поставщик проверит наличие и опубликует новое предложение.'):revalidation?'Заказ сохранён. Проверьте наличие и условия перед подтверждением.':comment??'Поставщику нужно подготовить новое предложение.'}/>:null}
    {supplier&&data.canPublish&&['AWAITING_CONFIRMATION','CONFIRMED','AWAITING_PAYMENT'].includes(order.status)&&!pending&&!resource.error?<>
    {data.agreed&&!needsProposal?<DmButton appearance="subtle" onClick={()=>setEditTerms(true)}>Изменить условия доставки</DmButton>:null}
    {needsProposal||revalidation||order.status==='AWAITING_CONFIRMATION'?<OrderConfirmationPanel
      requireProposal={needsProposal}
      loadStock={loadStock} order={{...order,items:order.items.map(item=>({...item,offer:item.offer??{productVariant:{product:{canonicalName:'Товар'}}}}))}}
      deliveryAmountMinor={delivery.method==='PICKUP'?'0':delivery.method==='CDEK'?null:deliveryDraftTotal(delivery)}
      proposalFields={disabled=><ProposalDeliveryFields value={delivery} onChange={setDelivery} disabled={disabled} items={order.items}/>}
      onPropose={async decisions=>{
        try{
          if(!data.canPublish)return 'Нет права отправлять предложение по этому заказу.';
          const proposal=proposalFromDecisions(order as ConfirmableOrder,decisions,proposalDelivery(delivery));
          await execute({action:'PUBLISH',expectedVersion:order.version,proposal,reason:decisions.flatMap(item=>item.reason?[item.reason]:[]).join('; ').slice(0,2000)||'Подтверждены состав и условия доставки'});
          return null;
        }catch(cause){return cause instanceof ZodError?cause.issues.find(issue=>issue.path.includes('schedule'))?.message??'Заполните адрес, условия и параметры доставки. Вес и размеры должны быть положительными числами.':cause instanceof Error?cause.message:'Не удалось отправить предложение. Введённые данные сохранены.';}
      }}
      onConfirm={async decisions=>{try{
        if(order.status==='AWAITING_CONFIRMATION')await api.confirmSupplierOrder(order.id,{decisions});
        else {
          if(decisions.some(item=>item.acceptedQuantity===0))return 'Для изменения состава отправьте клинике новое предложение. Полная отмена выполняется отдельно.';
          await execute({action:'CONFIRM_UNCHANGED',expectedVersion:order.version});
        }
        await refresh();return null;
      }catch(cause){await refresh();return cause instanceof Error?cause.message:'Не удалось сохранить решение';}}}
    />:null}</>:null}
  </>;
}
