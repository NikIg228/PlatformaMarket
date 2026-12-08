'use client';
import { useEffect, useState } from 'react';
import type { CartResponse, YandexCartContext, YandexCartEstimate, YandexCartInput } from '@marketplace/schemas';
import { DmButton, DmDropdown, DmField, DmFeedback, LoadingState, formatMoney } from '@marketplace/ui';
import { useWorkspace } from './workspace';
import styles from './purchase-delivery.module.css';

export function YandexDeliveryEstimate({ cart, disabled }: { cart: CartResponse; disabled: boolean }) {
  const { api, role } = useWorkspace();
  const [context, setContext] = useState<YandexCartContext | null>(null);
  const [addressId, setAddressId] = useState('');
  const [tariff, setTariff] = useState<YandexCartInput['tariff']>('express');
  const [cargoType, setCargoType] = useState<NonNullable<YandexCartInput['cargoType']>>('van');
  const [estimates, setEstimates] = useState<YandexCartEstimate[]>([]);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0), [calculation, setCalculation] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true); setContext(null); setEstimates([]); setError('');
    void api.yandexCartContext(cart.id).then(value => {
      if (!alive) return;
      setContext(value);
      setAddressId(current => value.addresses.some(address => address.id === current && address.ready) ? current : value.addresses.find(address => address.ready)?.id ?? '');
    }).catch(cause => { if (alive) setError(cause instanceof Error ? cause.message : 'Не удалось проверить доставку.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [api, cart.id, cart.version, attempt]);
  const address = context?.addresses.find(value => value.id === addressId && value.ready);
  const ready = Boolean(context?.enabled && context.cartVersion === cart.version && context.shipments.length && context.shipments.every(value => value.eligible) && address);
  useEffect(() => {
    let alive = true;
    setEstimates([]); setBusy(false);
    if (!ready || !context || !address || disabled) return;
    setBusy(true); setError('');
    const timer = setTimeout(() => {
      void Promise.all(context.shipments.map(shipment => api.yandexCartEstimate(cart.id, {
        expectedVersion: cart.version, addressId: address.id, addressVersion: address.version, offerIds: shipment.offerIds,
        tariff, ...(tariff === 'cargo' ? { cargoType } : {}),
      }))).then(values => { if (alive) setEstimates(values); })
        .catch(cause => { if (alive) setError(cause instanceof Error ? cause.message : 'Не удалось рассчитать доставку.'); })
        .finally(() => { if (alive) setBusy(false); });
    }, 500);
    return () => { alive = false; clearTimeout(timer); };
  }, [api, cart.id, cart.version, ready, context, address, tariff, cargoType, disabled, calculation]);
  const currentEstimates = estimates.filter(estimate => estimate.cartVersion === cart.version && estimate.addressId === addressId && estimate.addressVersion === address?.version && estimate.tariff === tariff);
  const total = currentEstimates.reduce((sum, estimate) => sum + BigInt(estimate.amountMinor), BigInt(0));
  return <section className={styles.stack} aria-label="Расчёт Яндекс Доставки">
    {loading && <LoadingState presentation="inline" label="Проверяем Яндекс Доставку…"/>}
    {error && <DmFeedback tone="warning" title="Расчёт недоступен" description={error} action={<DmButton disabled={busy || disabled} onClick={() => setAttempt(value => value + 1)}>Повторить</DmButton>}/>}
    {context && <>
      <DmField label="Адрес получения" required><DmDropdown value={addressId} disabled={disabled || loading} onChange={(_, data) => setAddressId(data.value)}>
        <option value="" disabled>Выберите сохранённый адрес</option>
        {context.addresses.map(value => <option key={value.id} value={value.id} disabled={!value.ready}>{value.label}{!value.ready ? ' · координаты не указаны' : ''}</option>)}
      </DmDropdown></DmField>
      {!context.addresses.length && <p role="status">Нет сохранённого адреса получения. Сначала заполните данные организации.</p>}
      {context.addresses.some(value=>!value.ready)&&<DmButton as="a" href={`/${role}/settings?tab=locations`}>Указать координаты получения</DmButton>}
      {context.shipments.filter(value => !value.eligible).map((shipment, index) => <p key={shipment.offerIds.join(',')} role="status">Отправление {index + 1}: {shipment.reason}</p>)}
      {ready && <DmField label="Тариф"><DmDropdown value={tariff} disabled={disabled} onChange={(_, data) => setTariff(data.value as YandexCartInput['tariff'])}>
        <option value="express">Экспресс</option><option value="courier">Курьер</option><option value="cargo">Грузовой</option>
      </DmDropdown></DmField>}
      {ready && tariff === 'cargo' && <DmField label="Кузов"><DmDropdown value={cargoType} disabled={disabled} onChange={(_, data) => setCargoType(data.value as typeof cargoType)}>
        <option value="van">Маленький</option><option value="lcv_m">Средний</option><option value="lcv_l">Большой</option><option value="lcv_xl">Очень большой</option>
      </DmDropdown></DmField>}
    </>}
    {busy && <LoadingState presentation="inline" label="Рассчитываем Яндекс Доставку…"/>}
    {!busy && currentEstimates.length > 0 && <>
      {currentEstimates.length > 1 && currentEstimates.map((estimate, index) => <p key={estimate.warehouseId}>Отправление {index + 1}: <strong>{formatMoney(estimate.amountMinor, 'KZT')}</strong></p>)}
      <p role="status">Предварительно за доставку: <strong>{formatMoney(total.toString(), 'KZT')}</strong></p>
      <p className={styles.note}>Пока доступен только расчёт, цена не фиксируется. Для отправки заказа выберите другой способ получения.</p>
      <DmButton disabled={disabled} onClick={() => setCalculation(value => value + 1)}>Пересчитать</DmButton>
    </>}
  </section>;
}
