"use client";
import {lazy, Suspense, useCallback, useRef, useState, type ReactNode} from 'react';
import {ActionFeedback,DmFeedback,DmButton,DmDialog,DmHeading,DmSurface,LoadingState,PermissionFields,usePermissions,formatMoney,SupplierDeliveryPlan} from '@marketplace/ui';
import {OrderPaymentChoice} from '../../../../packages/ui/src/order-payment-choice';
import type {OrderWorkflowResponse} from '@marketplace/schemas';
import {useWorkspace} from './workspace';
import {useResource} from './use-resource';
import {hasExpiredOrderProposal,purchasePaymentAmounts,purchasePaymentReview} from './purchase-payment-model';
import {PurchaseConfirmation} from './purchase-confirmation';
import styles from './purchase-layout.module.css';
import payment from './purchase-payment.module.css';

const PaymentDetails = lazy(()=>import('../../../../packages/ui/src/order-workflow-workspace').then(module=>({default:module.OrderWorkflowWorkspace})));

export function PurchasePayment({data,supplier,refresh,error}:{data:OrderWorkflowResponse;supplier:boolean;refresh:()=>Promise<void>;error:string|null}){
  const {api,organizationId,role,locale}=useWorkspace();
  const has=usePermissions();
  const order=data.order;
  const load=useCallback(()=>api.getOrderProposals(order.id),[api,order.id,order.version]);
  const resource=useResource(load,{retainDataOnChange:true,intervalMs:15000});
  const [open,setOpen]=useState(false),[downloadError,setDownloadError]=useState(''),[downloading,setDownloading]=useState(false);
  const [detailsLoaded,setDetailsLoaded]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null),downloadLock=useRef(false);
  const download=async(id:string,propagateError=false)=>{
    if(downloadLock.current)return;
    downloadLock.current=true;setDownloading(true);setDownloadError('');
    try{const result=await api.downloadDocument(id);const url=URL.createObjectURL(result.blob);const anchor=document.createElement('a');anchor.href=url;anchor.download=result.fileName??'invoice.pdf';anchor.click();URL.revokeObjectURL(url);}
    catch(cause){if(propagateError)throw cause;setDownloadError(cause instanceof Error?cause.message:'Не удалось скачать счёт. Повторите попытку.');}
    finally{downloadLock.current=false;setDownloading(false);}
  };
  if(!resource.data)return resource.error?<ActionFeedback tone="error" description={resource.error} action={<DmButton onClick={()=>void resource.refresh()}>Повторить</DmButton>}/>:<LoadingState label="Загружаем условия оплаты…"/>;
  const amounts=purchasePaymentAmounts(data,resource.data);
  const cardPayment=data.paymentChannel==='CARD';
  const review=cardPayment?null:purchasePaymentReview(data,resource.data);
  const invoice=cardPayment?undefined:data.manualInvoiceReservation;
  const invoiceExpired=Boolean(invoice && (invoice.releasedAt || ['DUE','EXPIRED'].includes(data.reservationState?.status ?? '')));
  const latePaid=Boolean(invoiceExpired && data.paymentSummary?.confirmedAmountMinor && data.paymentSummary.confirmedAmountMinor!=='0' && data.claims.every(claim=>claim.status==='CONFIRMED'));
  const needsReconciliation=Boolean(invoice && (invoiceExpired || data.claims.length));
  const waitingReview=data.claims.some(claim=>claim.status!=='CONFIRMED');
  const corrected = !waitingReview && data.corrections?.some(entry=>entry.status==='APPLIED');
  const checking = Boolean(data.correctionPending);
  const date=(value:string)=>new Intl.DateTimeFormat(locale==='kk'?'kk-KZ':'ru-KZ',{dateStyle:'medium',timeStyle:'short',timeZone:invoice?.timezone}).format(new Date(value));
  const expiredProposal=review==='expired'&&hasExpiredOrderProposal(resource.data);
  const reviewTitle=expiredProposal?'Срок предложения истёк':review==='proposal'?(supplier?'Ожидаем согласования клиники':'Согласуйте условия заказа'):review==='delivery'?'Согласование доставки':'Требуется актуализация';
  const stale=Boolean(error||resource.error);
  const total=amounts.totalAmountMinor===null?'Уточняется':formatMoney(amounts.totalAmountMinor,order.currency);
  const action=(button:ReactNode)=><div className={payment.action}><div className={payment.mobileAmount}><span>{cardPayment?'Сумма заказа':'К оплате'}</span><strong>{total}</strong></div>{button}</div>;
  const detailsButton=<DmButton ref={trigger} appearance={supplier?'secondary':'primary'} disabled={stale} onClick={()=>{setDetailsLoaded(true);setOpen(true);}}>{supplier?(data.claims.length || invoiceExpired?'Проверить перевод':data.invoiceDocumentId?'Открыть счёт':'Подготовить счёт'):data.claims.length?'Статус перевода':invoiceExpired?'Сообщить о ранее отправленном переводе':'Перевод по счёту'}</DmButton>;
  const bankTransferDetails=!cardPayment&&(data.claims.length>0||invoiceExpired||Boolean(data.platformaDelivery));
  const invoiceDownload=data.invoiceDocumentId&&!review&&!cardPayment?<DmButton appearance="subtle" disabled={downloading} onClick={()=>void download(data.invoiceDocumentId!)}>{downloading?<LoadingState presentation="inline" label="Скачиваем счёт…"/>:'Скачать счёт на оплату'}</DmButton>:null;
  const paymentDue=!review&&!needsReconciliation&&!cardPayment;
  const delivery=amounts.delivery;
  return <div className={`${styles.page} ${payment.page}`}>
    <div className={styles.heading}><DmHeading level={1} title={review?reviewTitle:needsReconciliation?'Сверка перевода':supplier?'Ожидается оплата':data.paymentChannel==='CARD'?'Оплата картой':'Выбор оплаты'}/><p className={styles.muted}>{order.orderNumber} · {supplier?order.buyer?.displayName:order.supplier?.displayName}</p></div>
    {stale?<ActionFeedback tone="error" description="Не удалось обновить условия оплаты. Повторите загрузку перед оплатой." action={<DmButton onClick={()=>void Promise.all([refresh(),resource.refresh()])}>Повторить</DmButton>}/>:null}
    <div className={styles.layout}>
      <DmSurface className={styles.panel}>
        <div className={styles.panelHeading}><DmHeading inline title="Состав заказа"/><span className={styles.muted}>{order.items.length} поз.</span></div>
        <div className={styles.columns} aria-hidden="true"><span>Товар</span><span>Цена</span><span>Кол-во</span><span className={styles.money}>Сумма</span></div>
        {order.items.map(item=><div className={`${styles.item} ${payment.item}`} key={item.id}>
          <strong className={styles.name}>{item.offer?.productVariant.product.canonicalName??'Товар'}</strong>
          <span className={payment.desktopValue}>{formatMoney(item.unitPriceMinor,order.currency)}</span>
          <span className={payment.desktopValue}>{item.acceptedQuantity??item.quantity}</span>
          <span className={payment.mobileLine}>{item.acceptedQuantity??item.quantity} × {formatMoney(item.unitPriceMinor,order.currency)}</span>
          <strong className={styles.money}>{formatMoney(item.totalPriceMinor,order.currency)}</strong>
        </div>)}
        <SupplierDeliveryPlan snapshot={resource.data.agreed} supplierName={order.supplier?.displayName} confirmedAmountMinor={data.paymentSummary?.confirmedAmountMinor} timezone={order.responseCalendar?.calendar.timezone}/>
      </DmSurface>
      <aside className={payment.aside} aria-label="Оплата заказа"><DmSurface className={`${styles.panel} ${payment.summary}`}>
        <DmHeading inline title={!supplier&&paymentDue?'К оплате':'Сумма заказа'}/>
        <div className={styles.totals}><span>Товары</span><span>{formatMoney(order.subtotalAmountMinor,order.currency)}</span></div>
        <div className={styles.totals}><span>Доставка</span><span>{amounts.deliveryAmountMinor===null?'Не согласована':formatMoney(amounts.deliveryAmountMinor,order.currency)}</span></div>
        <div className={payment.desktopTotal}><strong>{review&&resource.data.agreed?'Последний согласованный итог':paymentDue?'Итого к оплате':'Итого'}</strong><strong>{total}</strong></div>
        {invoice ? <><p>Срок счёта: {date(invoice.dueAt)} по времени поставщика</p>{invoice.reviewUntil ? <p>Резерв на время сверки: до {date(invoice.reviewUntil)}</p> : null}
          {checking ? <p role="status">Проверяем исправление перевода. До решения повторно платить не нужно.</p> :
           corrected && data.paymentSummary ? <p role="status">Оплата исправлена. Учтено {formatMoney(data.paymentSummary.confirmedAmountMinor,order.currency)}. Остаток по счёту {formatMoney(data.paymentSummary.remainingAmountMinor,order.currency)}.
             {invoiceExpired ? ' Резерв истёк. Дождитесь согласования условий перед оплатой.' : ''}</p> :
           needsReconciliation ? <p role="status">{invoice.releasedAt ? 'Резерв освобождён.' : invoiceExpired ? 'Срок резерва истёк.' : waitingReview?'Перевод ожидает подтверждения поставщика.':'Поступление подтверждено.'} {latePaid ? 'Деньги подтверждены. Согласуйте исполнение или оформите возврат.' : invoiceExpired||waitingReview?'Дождитесь сверки перед повторной оплатой.':data.paymentSummary?.remainingAmountMinor!=='0'?'По счёту остаётся доплата.':''}</p> : null}</> : null}
        {checking ? detailsButton : review?<>
          <DmFeedback tone="warning" title="" description={review==='proposal'?(supplier?'Клиника проверяет предложенные условия. Оплата станет доступна после согласования.':'Проверьте состав, стоимость и доставку перед оплатой.'):review==='delivery'?(supplier?'Подтвердите способ, стоимость и срок доставки вместе с составом заказа.':'Способ доставки выбран. Поставщик уточнит стоимость и срок — вы согласуете их до оплаты.'):(supplier?'Резерв или срок условий истёк. Заказ сохранён. Проверьте наличие и подтвердите условия заново.':'Срок резерва или условий истёк. Заказ сохранён. Поставщик проверит наличие и условия — после этого можно оплатить.')}/>
          {!stale?<PurchaseConfirmation order={order} events={data.events} supplier={supplier} compact latePayment={latePaid} revalidation={review==='expired'} refresh={async()=>{await refresh();await resource.refreshAfterWrite();}}/>:null}
          {latePaid?detailsButton:null}
        </>:!supplier?<PermissionFields required={['order.approve','payment.view']}>
          {bankTransferDetails?<>{detailsButton}{invoiceDownload}</>:!stale?<OrderPaymentChoice api={api} orderId={order.id} version={order.version} locale={locale} presentation="choices" onStarted={refresh} renderAction={action}>{action(detailsButton)}{invoiceDownload}</OrderPaymentChoice>:null}
          <p className={styles.note}>Покупатель и получатель документов — клиника.</p>
        </PermissionFields>:<>
          {!corrected ? <><p className={payment.status} role="status">{data.claims.length?'Клиника сообщила о переводе':data.paymentChannel==='CARD'?'Ожидаем подтверждения банка':'Ожидаем оплату клиники'}</p>
          <p className={styles.note}>{data.paymentChannel==='CARD'?'Оплата картой. Статус обновится после подтверждения банка.':data.claims.length?'Проверьте поступление по банковскому счёту.':'Клиника выбирает способ оплаты.'}</p></> : null}
          {data.paymentChannel!=='CARD'?(needsReconciliation?detailsButton:action(detailsButton)):action(has('support.ticket.view')?<DmButton as="a" href={`/${role}/messages?contextType=ORDER&contextId=${order.id}`}>Написать клинике</DmButton>:null)}
          {latePaid&&!stale?<PurchaseConfirmation order={order} events={data.events} supplier compact latePayment refresh={async()=>{await refresh();await resource.refreshAfterWrite();}}/>:null}
          {!cardPayment&&!latePaid&&!data.invoiceDocumentId&&!data.claims.length&&resource.data.agreed&&!stale?<PurchaseConfirmation order={order} events={data.events} supplier compact refresh={async()=>{await refresh();await resource.refreshAfterWrite();}}/>:null}
        </>}
        {delivery?<section className={payment.delivery}><DmHeading title="Доставка"/><p>{delivery.method==='PICKUP'?'Самовывоз':delivery.method==='SUPPLIER'?'Доставка поставщика':'Доставка Market'}</p><p>{delivery.method==='PICKUP'?delivery.address:delivery.destination}</p></section>:<p className={styles.note}>{order.deliveryRequest?.method==='PICKUP'?'Самовывоз': 'Стоимость и условия доставки ещё не согласованы.'}</p>}
        {supplier?invoiceDownload:null}
        {downloadError?<ActionFeedback tone="error" description={downloadError}/>:null}
        {has('support.ticket.view')&&!(supplier&&data.paymentChannel==='CARD')?<DmButton as="a" appearance="subtle" href={`/${role}/messages?contextType=ORDER&contextId=${order.id}`}>Написать {supplier?'клинике':'поставщику'}</DmButton>:null}
      </DmSurface></aside>
    </div>
    {!cardPayment?<DmDialog open={open} unmountOnClose={false} onOpenChange={setOpen} onClosed={()=>{trigger.current?.focus();void refresh();void resource.refresh();}} title={supplier?'Счёт и проверка перевода':'Банковский перевод'} size="wide" mobileFullscreen>
      {detailsLoaded?<Suspense fallback={<LoadingState label="Загружаем оплату по счёту…"/>}><PaymentDetails paymentOnly orderId={order.id} organizationId={organizationId} api={api} onDownload={id=>download(id,true)} locale={locale}/></Suspense>:null}
    </DmDialog>:null}
  </div>;
}
