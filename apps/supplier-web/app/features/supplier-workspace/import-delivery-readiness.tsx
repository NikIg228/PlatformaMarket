'use client';
import {useEffect,useState} from 'react';
import type {MarketplaceApiClient} from '@marketplace/api-client';
import type {SupplierDeliveryReadiness} from '@marketplace/schemas';
import {DmButton,LoadingState,ActionFeedback} from '@marketplace/ui';

export function ImportDeliveryReadiness({api,revision}:{api:MarketplaceApiClient;revision:string}){
  const [data,setData]=useState<SupplierDeliveryReadiness|null>(null);
  const [error,setError]=useState(false),[attempt,setAttempt]=useState(0);
  useEffect(()=>{let active=true;setData(null);setError(false);
    void api.supplierDeliveryReadiness().then(result=>{if(active)setData(result);}).catch(()=>{if(active)setError(true);});
    return()=>{active=false;};
  },[api,revision,attempt]);
  if(error)return <ActionFeedback tone="warning" description="Не удалось проверить готовность доставки." action={<DmButton onClick={()=>setAttempt(value=>value+1)}>Повторить</DmButton>}/>;
  if(!data)return <LoadingState presentation="inline" label="Проверяем готовность ассортимента к доставке…"/>;
  const missing=data.items.filter(item=>!item.methods.includes('CDEK'));
  return <details>
    <summary>Доставка всего ассортимента: СДЭК доступен для {data.ready} из {data.total} предложений</summary>
    <p>Готовность к доставке проверяется отдельно от модерации. Для остальных предложений можно настроить самовывоз или собственную доставку.</p>
    {missing.slice(0,10).map(item=><p key={item.offerId}>{item.name}: {item.cdekReason}.</p>)}
    <DmButton as="a" href="/supplier/settings?tab=delivery">Все предложения и настройки доставки</DmButton>
  </details>;
}
