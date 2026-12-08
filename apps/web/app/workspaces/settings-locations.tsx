'use client';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { DmButton, DmFeedback, LoadingState, usePermissions } from '@marketplace/ui';
import { useWorkspace } from './workspace';
import { useResource } from './use-resource';
import { SettingsDelivery } from './settings-delivery';
import { PermissionBoundary } from './permission-boundary';
import { DeliveryAddressEditor } from './delivery-address-editor';
import type { SettingsCity } from './settings-organization';
import styles from './delivery-address-settings.module.css';

export function SettingsLocations({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const { role } = useWorkspace();
  const has = usePermissions();
  const [addressDirty, setAddressDirty] = useState(false), [policyDirty, setPolicyDirty] = useState(false);
  useEffect(() => { onDirtyChange(addressDirty || policyDirty); return () => onDirtyChange(false); }, [addressDirty, policyDirty, onDirtyChange]);
  return <div className={styles.page}>
    <PermissionBoundary required={['geo.view']}><AddressSettings onDirtyChange={setAddressDirty} sidebar={role === 'supplier' ? <PermissionBoundary required={['delivery.view']}><SettingsDelivery onDirtyChange={setPolicyDirty}/></PermissionBoundary> : undefined}/></PermissionBoundary>
    {role === 'supplier' && !has('geo.view') && <PermissionBoundary required={['delivery.view']}><SettingsDelivery onDirtyChange={setPolicyDirty}/></PermissionBoundary>}
  </div>;
}

function AddressSettings({ onDirtyChange, sidebar }: { onDirtyChange: (dirty: boolean) => void; sidebar?: ReactNode }) {
  const { api } = useWorkspace();
  const load = useCallback(async () => {
    const [items, cities] = await Promise.all([api.deliveryAddressSettings(), api.get<SettingsCity[]>('/catalog/cities')]);
    return { items, cities };
  }, [api]);
  const resource = useResource(load);
  return <div className={styles.page}>
    {!resource.data ? resource.error ? <DmFeedback tone="danger" title="Не удалось загрузить доставку" description={resource.error} action={<DmButton onClick={() => void resource.refresh()}>Повторить</DmButton>}/> : <LoadingState label="Загружаем доставку…"/> :
      <DeliveryAddressEditor initial={resource.data.items} cities={resource.data.cities} onDirtyChange={onDirtyChange} sidebar={sidebar}/>}

  </div>;
}
