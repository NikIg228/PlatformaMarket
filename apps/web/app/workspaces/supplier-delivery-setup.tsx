'use client';
import {useEffect,useState} from 'react';
import {DmButton,DmFeedback,usePermissions} from '@marketplace/ui';
import {useWorkspace} from './workspace';
export function SupplierDeliverySetup(){
  const {api,organizationId}=useWorkspace(),has=usePermissions();
  const [needed,setNeeded]=useState(false);
  useEffect(()=>{let alive=true;setNeeded(false);if(has('delivery.view'))void api.supplierDeliverySettings().then(result=>{if(alive)setNeeded(result.policy===null);}).catch(()=>{});return()=>{alive=false;};},[api,organizationId,has]);
  return needed?<DmFeedback title="Настройте получение товаров" description="Выберите доставку и самовывоз, затем проверьте готовность предложений." action={<DmButton as="a" href="/supplier/settings?tab=delivery">Настроить доставку</DmButton>}/>:null;
}
