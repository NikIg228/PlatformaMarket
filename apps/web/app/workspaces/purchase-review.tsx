"use client";
import {Delete20Regular} from '@fluentui/react-icons/svg/delete';
import {useCallback,useEffect,useRef,useState} from 'react';
import {useParams,useRouter} from 'next/navigation';
import {ActionFeedback,DmButton,DmHeading,DmInput,DmSurface,LoadingState,formatMoney} from '@marketplace/ui';
import {MarketplaceApiError} from '@marketplace/api-client';
import {parseOrderQuantity,boundedQuantityInput,MAX_ORDER_QUANTITY} from '@marketplace/schemas';
import type {CartResponse,CartValidationResponse,CheckoutCartRequest} from '@marketplace/schemas';
import {cartCommercialChanges} from '../../../buyer-web/app/features/purchasing/cart-commercial-changes';
import {readCatalogDelivery,catalogDeliveryKey,type CatalogDeliveryPreference} from '../../../buyer-web/app/features/purchasing/catalog-delivery-preference';
import {useWorkspace} from './workspace';
import {useResource} from './use-resource';
import {PermissionBoundary} from './permission-boundary';
import {canSubmitPurchase} from './purchase-submit';
import {PurchaseDeliveryPlan,type SelectedDeliveryPlan} from './purchase-delivery-plan';
import {usePurchaseSticky} from './purchase-sticky';
import styles from './purchase-layout.module.css';

export default function PurchaseReview(){return <PermissionBoundary required={['order.create']}><Review/></PermissionBoundary>;}
function Review(){
  const {id}=useParams<{id:string}>();
  const {api,organizationId}=useWorkspace();const router=useRouter();
  const load=useCallback(async()=>{const cart=await api.getCart(id);return {cart,validation:['DRAFT','ACTIVE'].includes(cart.status)?await api.validateCart(id):null};},[api,id]);
  const resource=useResource(load,{automatic:false});
  if(!resource.data)return resource.error?<ActionFeedback tone="error" description={resource.error} action={<DmButton onClick={()=>void resource.refresh()}>Повторить</DmButton>}/>:<LoadingState label="Загружаем заказ…"/>;
  return <Draft key={`${organizationId}:${id}`} cart={resource.data.cart} validation={resource.data.validation}
    refresh={resource.refreshAfterWrite} error={resource.error} onOrder={orderId=>router.replace(`/clinic/orders/${orderId}`)}/>;
}
function Draft({cart,validation,refresh,error:loadError,onOrder}:{cart:CartResponse;validation:CartValidationResponse|null;refresh:()=>Promise<void>;error:string|null;onOrder:(id:string)=>void}){
  const {api,organizationId}=useWorkspace();
  const [postponed,setPostponed]=useState<string|null>(null);
  const [selectedPlan,setSelectedPlan]=useState<SelectedDeliveryPlan|null>(null);
  const [catalogDelivery,setCatalogDelivery]=useState<CatalogDeliveryPreference|null>(null);
  const [deliveryMethod,setDeliveryMethod]=useState('');
  useEffect(()=>{setCatalogDelivery(readCatalogDelivery(organizationId,cart));},[organizationId,cart]);
  const [completedOrders,setCompletedOrders]=useState<Array<{id:string;orderNumber?:string}>>([]);
  const sticky=usePurchaseSticky();
  const [values,setValues]=useState<Record<string,string>>({});const [busy,setBusy]=useState(false);const [error,setError]=useState('');
  const lock=useRef(false);const pending=useRef<CheckoutCartRequest|null>(null);
  const storageKey=`delivery-plan:${organizationId}:${cart.id}`;
  const openCheckout=useCallback(async()=>{if(!cart.checkout)return;const result=await api.getCheckout(cart.checkout.id);if(result.status==='COMPLETED'&&result.supplierOrders.length){if(result.supplierOrders.length===1)onOrder(result.supplierOrders[0].id);else setCompletedOrders(result.supplierOrders);}else setError(result.status==='FAILED'?'Не удалось зарезервировать товары. Заказ не отправлен. Вернитесь в каталог и оформите новую покупку.':'Проверяем результат отправки. Обновите состояние заказа.');},[api,cart.checkout,onOrder]);
  useEffect(()=>{if(cart.checkout)void openCheckout().catch(()=>setError('Не удалось проверить результат отправки. Повторите проверку.'));},[openCheckout]);
  const act=async(work:()=>Promise<unknown>)=>{if(lock.current)return;lock.current=true;setBusy(true);setError('');try{await work();await refresh();}catch(cause){setError(cause instanceof Error?cause.message:'Не удалось сохранить изменения. Ввод сохранён.');await refresh();}finally{lock.current=false;setBusy(false);}};
  const changed=cart.items.some(item=>values[item.id]!==undefined&&values[item.id]!==String(item.quantity));
  const editable=['DRAFT','ACTIVE'].includes(cart.status)&&!cart.checkout&&!pending.current;
  const canSubmit=canSubmitPurchase({status:cart.status,hasCheckout:Boolean(cart.checkout),busy,changed,version:cart.version,validatedVersion:validation?.cartVersion,canCheckout:validation?.canCheckout,requiresAcceptance:validation?.requiresAcceptance,pending:Boolean(pending.current)});
  const total=cart.items.reduce((sum,item)=>sum+BigInt(item.totalPriceMinor),BigInt(0)).toString();
  const currentPlan=selectedPlan?.version===cart.version&&!changed?selectedPlan:null;
  const catalogAmount=!changed&&!validation?.requiresAcceptance&&catalogDelivery?.method===deliveryMethod?catalogDelivery.amount:null;
  const amount=currentPlan?.amountMinor??catalogAmount;
  const withDelivery=amount!=null?(BigInt(total)+BigInt(amount)).toString():null;
  const totalLabel=currentPlan?.amountMinor!=null?'Итого с доставкой':catalogDelivery?.demo?'Итого с доставкой · тестовый расчёт':'Итого с доставкой · предварительно';
  const deliveryReady=Boolean(currentPlan);
  const submit=()=>{if(!canSubmit||(!pending.current&&!deliveryReady))return;void act(async()=>{
    pending.current??={expectedVersion:cart.version,idempotencyKey:`purchase:${cart.id}`,deliveryPlan:currentPlan!.plan};
    try{const result=await api.checkoutCart(cart.id,pending.current);if(result.status==='COMPLETED'&&result.supplierOrders[0]){try{sessionStorage.removeItem(storageKey);sessionStorage.removeItem(catalogDeliveryKey(organizationId,cart.id));}catch{/* Navigation does not depend on browser storage. */}if(result.supplierOrders.length===1)onOrder(result.supplierOrders[0].id);else setCompletedOrders(result.supplierOrders);}else throw new Error('Оформление ещё не завершено. Проверьте результат.');}
    catch(cause){if(cause instanceof MarketplaceApiError&&cause.status>=400&&cause.status<500&&cause.status!==408)pending.current=null;throw cause;}
  });};
  if(completedOrders.length)return <DmSurface className={styles.panel}><DmHeading title="Заказы отправлены поставщикам"/>{completedOrders.map(order=><p key={order.id}><DmButton as="a" href={`/clinic/orders/${order.id}`}>{order.orderNumber??"Открыть заказ"}</DmButton></p>)}</DmSurface>;
  return <div className={styles.page}>
    <div className={styles.heading}><div className={styles.reviewHeading}><DmHeading inline level={1} title="Проверьте заказ"/><DmButton as="a" href="/clinic/orders?group=drafts" appearance="subtle">К черновикам</DmButton></div><p className={styles.muted}>{[...new Set(cart.items.map(item=>item.offer?.supplier?.organization.displayName).filter(Boolean))].join(' · ')||'Заказ поставщику'}</p></div>
    {postponed&&<ActionFeedback tone="success" description="Товар сохранён в отдельном черновике." action={<DmButton as="a" href={`/clinic/purchase/${postponed}`}>Открыть черновик</DmButton>}/>}
    {(error||loadError)&&<ActionFeedback tone="error" description={error||loadError||''} action={<DmButton disabled={busy} onClick={()=>void act(async()=>{await openCheckout();})}>Проверить состояние</DmButton>}/>}
    {cart.checkout?.status==='FAILED'&&<DmButton as="a" href="/catalog">Вернуться в каталог</DmButton>}
    {!cart.items.length?<DmSurface className={styles.panel}><p>В заказе нет товаров.</p><DmButton as="a" href="/catalog">Перейти в каталог</DmButton></DmSurface>:<form onSubmit={event=>{event.preventDefault();submit();}} className={`${styles.layout} ${styles.reviewLayout}`}>
      <DmSurface className={styles.panel}>
        <div className={styles.panelHeading}><DmHeading title="Состав заказа"/><span className={styles.muted}>{cart.items.length} поз.</span></div>
        <div className={`${styles.columns} ${styles.editableRow}`} aria-hidden="true"><span>Товар</span><span>Цена</span><span>Кол-во</span><span className={styles.money}>Сумма</span></div>
        <div className={styles.items}>{cart.items.map(item=>{
          const checked=validation?.items.find(entry=>entry.cartItemId===item.id);
          const value=values[item.id]??String(item.quantity);
          const validQuantity=parseOrderQuantity(value)!==null;
          const name=item.offer?.productVariant?.product.canonicalName??'Товар';
          return <div id={`delivery-item-${item.offerId}`} key={item.id} className={`${styles.item} ${styles.editableRow}`}>
            <div className={styles.name}><strong>{name}</strong>{new Set(cart.items.map(row=>row.offer?.supplierOrganizationId)).size>1&&<span className={styles.note}>{item.offer?.supplier?.organization.displayName}</span>}{typeof item.offer?.productVariant?.sku==='string'&&<span className={styles.note}>Артикул: {item.offer.productVariant.sku}</span>}</div>
            <span><span className={styles.mobileLabel}>Цена</span>{formatMoney(item.unitPriceMinor,cart.currency)}</span>
            <div className={styles.quantity}><span className={styles.mobileLabel}>Количество</span><DmInput quantity type="number" min="0.000001" max={MAX_ORDER_QUANTITY} step="0.000001" aria-label={`Количество: ${name}`} aria-invalid={!validQuantity} aria-describedby={!validQuantity?`quantity-error-${item.id}`:undefined} value={value} disabled={!editable||busy} onChange={(_,data)=>setValues(previous=>({...previous,[item.id]:boundedQuantityInput(data.value,value)}))}/></div>
            <strong className={styles.money}><span className={styles.mobileLabel}>Сумма</span>{formatMoney(item.totalPriceMinor,cart.currency)}</strong>
            <div className={value!==String(item.quantity)?styles.saveQuantity:styles.remove}>{value!==String(item.quantity)?<DmButton disabled={busy||!editable||!validQuantity} onClick={()=>void act(async()=>{await api.updateCartItem(cart.id,item.id,{expectedVersion:cart.version,quantity:Number(value)});setValues(previous=>{const next={...previous};delete next[item.id];return next;});})}>Сохранить количество</DmButton>:<DmButton appearance="subtle" icon={<Delete20Regular/>} aria-label={`Убрать ${name}`} disabled={busy||!editable} onClick={()=>void act(()=>api.removeCartItem(cart.id,item.id,{expectedVersion:cart.version}))}/>}</div>
            {!validQuantity&&<p id={`quantity-error-${item.id}`} className={styles.changes} role="alert">Укажите количество от 0,000001 до 100, не более 6 знаков после запятой.</p>}
            {editable&&<div className={styles.changes}><DmButton appearance="subtle" disabled={busy||changed} onClick={()=>void act(async()=>{const target=await api.postponeCartItem(cart.id,item.id,{expectedVersion:cart.version});setPostponed(target.id);})}>Отложить в черновик</DmButton></div>}
            {checked&&(checked.changes.length>0||checked.status==='UNAVAILABLE')&&<div className={styles.changes} role="status">
              {checked.status==='UNAVAILABLE'&&<span>Недоступно в выбранном количестве. Измените количество или уберите товар.</span>}
              {checked.current&&<><span>Актуальная цена: {formatMoney(checked.current.unitPriceMinor,cart.currency)} · сумма: {formatMoney(checked.current.totalPriceMinor,cart.currency)}</span>{cartCommercialChanges(checked.previous,checked.current).map(text=><span key={text}>{text}</span>)}</>}
            </div>}
          </div>;
        })}</div>
      </DmSurface>
      <aside ref={sticky.ref} id="purchase-summary" className={`${styles.reviewAside} ${sticky.fits?styles.sticky:''}`}>
        <DmSurface className={`${styles.panel} ${styles.decision} ${styles.reviewDecision}`}>
          <div className={styles.summary}><DmHeading inline title="Сумма заказа"/>
          <div className={styles.totals}><span>Товары</span><strong className={styles.total}>{formatMoney(total,cart.currency)}</strong></div>
          <div className={styles.totals}><span>Доставка</span><span>{amount!=null?formatMoney(amount,cart.currency):'Уточняется'}</span></div>
          {withDelivery&&<div className={styles.totals}><strong>{totalLabel}</strong><strong>{formatMoney(withDelivery,cart.currency)}</strong></div>}
          </div><section className={`${styles.delivery} ${styles.reviewDelivery}`} aria-label="Условия доставки">
            <DmHeading inline title="Доставка"/>
            <PurchaseDeliveryPlan cart={cart} disabled={!editable||busy||changed} onChange={setSelectedPlan} onMethodChange={setDeliveryMethod}/>
          </section>
          {validation?.requiresAcceptance&&<DmButton disabled={busy||!editable||changed} onClick={()=>void act(()=>api.repriceCart(cart.id,{expectedVersion:cart.version,acceptedItems:validation.items.flatMap(item=>item.current?[{cartItemId:item.cartItemId,snapshot:item.current}]:[])}))}>Принять изменения условий</DmButton>}
          <DmButton fullWidth type="submit" appearance="primary" disabled={!canSubmit||(!pending.current&&!deliveryReady)}>{pending.current?'Проверить отправку':'Отправить поставщику'}</DmButton>
          {busy?<LoadingState presentation="inline" label="Сохраняем заказ…"/>:<p className={styles.note}>{changed?'Сохраните изменённое количество перед отправкой.':'Оплата после согласования условий.'}</p>}
        </DmSurface>
      </aside>
    </form>}
    {cart.items.length>0&&<DmSurface className={styles.mobileTotal}><div><span className={styles.note}>{withDelivery?totalLabel:'Товары'}</span><strong>{formatMoney(withDelivery??total,cart.currency)}</strong></div><DmButton as="a" href="#purchase-summary">К доставке</DmButton></DmSurface>}
  </div>;
}
