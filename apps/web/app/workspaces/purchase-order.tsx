"use client";
import {useCallback} from 'react';
import {useParams} from 'next/navigation';
import {ActionFeedback,DmButton,DmDisclosureSummary,DmHeading,DmSurface,LoadingState,PermissionFields,StatusTag,formatMoney,formatStatus} from '@marketplace/ui';
import type {SupplierOrderResponse,OrderWorkflowResponse} from '@marketplace/schemas';
import {PurchaseConfirmation} from './purchase-confirmation';
import {useWorkspace} from './workspace';
import {useResource} from './use-resource';
import {usePurchaseSticky} from './purchase-sticky';
import {OrderResponseDeadline} from './order-response-deadline';
import styles from './purchase-layout.module.css';
import {PurchasePayment} from './purchase-payment';
import {isPaymentStage} from './purchase-payment-model';
import OrderDetail from './order-detail';

const executionStates = new Set<OrderWorkflowResponse['status']>([
  'PAID', 'ASSEMBLING', 'READY_TO_SHIP', 'SHIPPED', 'IN_TRANSIT', 'DELIVERED',
  'PARTIALLY_FULFILLED', 'RETURN_DISPUTE', 'REJECTED', 'CANCELLED',
]);

export default function PurchaseOrder(){
  const {id}=useParams<{id:string}>();const {api,role,organizationId}=useWorkspace();
  const load=useCallback(()=>api.getOrderWorkflow(id),[api,id,organizationId]);
  const resource=useResource(load,{intervalMs:15000});
  if(!resource.data)return resource.error?<ActionFeedback tone="error" description={resource.error} action={<DmButton onClick={()=>void resource.refresh()}>Повторить</DmButton>}/>:<LoadingState label="Загружаем заказ…"/>;
  if(isPaymentStage(resource.data))return <PurchasePayment key={`${organizationId}:${id}`} data={resource.data} supplier={role==='supplier'} refresh={resource.refreshAfterWrite} error={resource.error}/>;
  if(executionStates.has(resource.data.status)||resource.data.paidParts?.some(part=>part.status==='ACCEPTED'))return <OrderDetail key={`${organizationId}:${id}`}/>;
  return <Order key={`${organizationId}:${id}`} order={resource.data.order} events={resource.data.events} requiresRevalidation={['DUE','EXPIRED'].includes(resource.data.reservationState?.status??'')} supplier={role==='supplier'} refresh={resource.refreshAfterWrite} error={resource.error}/>;
}
function Order({order,events,supplier,refresh,error,requiresRevalidation}:{order:SupplierOrderResponse;events:OrderWorkflowResponse['events'];supplier:boolean;refresh:()=>Promise<void>;error:string|null;requiresRevalidation:boolean}){
  const {role,locale}=useWorkspace();const {ref,fits}=usePurchaseSticky();
  const delivery=order.deliveryRequest;
  const deliveryShipments=delivery?.method==='CDEK_SANDBOX'?(delivery.shipments??(delivery.snapshot?[{quoteId:delivery.quoteId,tariffCode:delivery.tariffCode,snapshot:delivery.snapshot}]:[])):[];
  const waiting=order.status==='AWAITING_CONFIRMATION';
  return <div id={`supplier-order-${order.id}`} tabIndex={-1} className={styles.page}>
    <div className={styles.heading}><DmHeading level={1} title={supplier&&waiting?'Новый заказ':waiting?'Заказ отправлен':formatStatus(order.status)}/><p className={styles.muted}>{order.orderNumber} · {supplier?order.buyer?.displayName:order.supplier?.displayName}</p></div>
    {error&&<ActionFeedback tone="error" description="Не удалось обновить заказ. Показаны последние загруженные данные." action={<DmButton onClick={()=>void refresh()}>Повторить</DmButton>}/>}
    <div className={styles.layout}>
      <DmSurface className={styles.panel}>
        <div className={styles.panelHeading}><DmHeading title="Состав заказа"/><span className={styles.muted}>{order.items.length} поз.</span></div>
        <div className={styles.columns} aria-hidden="true"><span>Товар</span><span>Цена</span><span>Кол-во</span><span className={styles.money}>Сумма</span></div>
        {order.items.map(item=><div className={styles.item} key={item.id}>
          <strong className={styles.name}>{item.offer?.productVariant.product.canonicalName??'Товар'}</strong>
          <span><span className={styles.mobileLabel}>Цена</span>{formatMoney(item.unitPriceMinor,order.currency)}</span>
          <span className={styles.quantity}><span className={styles.mobileLabel}>Количество</span>{item.quantity}</span>
          <strong className={styles.money}><span className={styles.mobileLabel}>Сумма</span>{formatMoney(item.totalPriceMinor,order.currency)}</strong>
          {item.decisionReason&&<p className={styles.changes}>{item.decisionReason}</p>}
        </div>)}
      </DmSurface>
      <aside ref={ref} className={`${styles.decision} ${fits?styles.sticky:''}`}>
        <DmSurface className={`${styles.panel} ${styles.decision}`}>
          <DmHeading title="Сумма заказа"/>
          <div className={styles.totals}><span>Товары</span><strong className={styles.total}>{formatMoney(order.subtotalAmountMinor,order.currency)}</strong></div>
          <StatusTag tone="neutral">{formatStatus(order.status)}</StatusTag>
          {waiting&&order.responseStartedAt&&Date.parse(order.responseStartedAt)>Date.now()&&!order.responseReceivedAt?<p className={styles.note}>Обработка начнётся {new Intl.DateTimeFormat(locale==='kk'?'kk-KZ':'ru-KZ',{timeZone:order.responseCalendar?.calendar.timezone,dateStyle:'medium',timeStyle:'short'}).format(new Date(order.responseStartedAt))}. Уведомление поставщику и отсчёт ответа начнутся в это время.</p>:null}
          {waiting&&order.responseOverdueAt&&<StatusTag tone="warning">Ответ задерживается</StatusTag>}
          {waiting&&requiresRevalidation&&<p className={styles.note}>Заказ сохранён. Перед подтверждением проверим наличие и условия.</p>}
          {order.proposalState!=='AGREED'?<section className={styles.delivery}><DmHeading title="Доставка"/>
            <p className={styles.muted}>{delivery?.method==='CDEK_SANDBOX'?'СДЭК':delivery?.method==='SUPPLIER'?'Доставка поставщика':delivery?.method==='PICKUP'?'Самовывоз':'Способ ещё не согласован'}</p>
            {deliveryShipments.map(part=>{const tariff=part.snapshot.tariffs.find(x=>x.code===part.tariffCode);return <div key={part.quoteId}><p className={styles.address}>{part.snapshot.fromCityName} → {part.snapshot.destination}</p>{tariff&&<p>{tariff.name} · {formatMoney(tariff.amountMinor,'KZT')} · {tariff.minDays}–{tariff.maxDays} дн.</p>}</div>;})}
            {delivery?.method==='SUPPLIER'&&<p className={styles.address}>{delivery.address}</p>}
            <p className={styles.note}>{supplier?'Запрос клиники. Стоимость и срок ещё не согласованы.':'Стоимость и срок подтвердит поставщик.'}</p>
          </section>:null}
          {!error&&<PurchaseConfirmation order={order} events={events} supplier={supplier} refresh={refresh}/>}
          <PermissionFields required={['support.ticket.view']}><DmButton as="a" href={`/${role}/messages?contextType=ORDER&contextId=${order.id}`}>Написать {supplier?'клинике':'поставщику'}</DmButton></PermissionFields>
          {!supplier&&waiting&&<p className={styles.note}>Заказ отправлен. Оплата после согласования условий.</p>}
          <details><DmDisclosureSummary>{supplier?'Срок вашего ответа':'Срок ответа поставщика'}</DmDisclosureSummary><div className={styles.deadlineContent}><OrderResponseDeadline order={order} role={role} locale={locale}/></div></details>
        </DmSurface>
      </aside>
    </div>
  </div>;
}
