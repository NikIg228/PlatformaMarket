'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Option } from '@fluentui/react-components';
import { saveDeliveryAddressSchema, type DeliveryAddressFields, type DeliveryAddressSettingsItem, type SaveDeliveryAddress } from '@marketplace/schemas';
import { DmButton, DmCheckbox, DmDialog, DmField, DmFluentDropdown, DmInput, DmSurface, DmHeading, DmFeedback, DmTable, DmTextarea, LoadingState, usePermissions, useSaveToast, useUnsavedChanges } from '@marketplace/ui';
import { useWorkspace } from './workspace';
import type { SettingsCity } from './settings-organization';
import styles from './delivery-address-settings.module.css';

const blank = (): DeliveryAddressFields => ({ name: '', cityId: '', street: '', house: '', building: '', entrance: '', floor: '', office: '', intercom: '', postalCode: '', contactName: '', phone: '', hours: '', instructions: '' });
const savedDraft = (row: DeliveryAddressSettingsItem): SaveDeliveryAddress => ({ id: row.id, kind: row.kind, expectedVersion: row.version, fields: row.fields ?? { ...blank(), name: row.label, cityId: row.cityId ?? '' }, makeDefault: row.isDefault });

export function DeliveryAddressEditor({ initial, cities, onDirtyChange, sidebar, creation, onCreated, onCancel, onBusyChange }: { initial: DeliveryAddressSettingsItem[]; cities: SettingsCity[]; onDirtyChange: (value: boolean) => void; sidebar?: ReactNode; creation?: boolean; onCreated?: (items: DeliveryAddressSettingsItem[]) => void; onCancel?: () => void; onBusyChange?: (busy: boolean) => void }) {
  const { api, role } = useWorkspace(), has = usePermissions(), notify = useSaveToast();
  const supplier = role === 'supplier', kind = supplier ? 'WAREHOUSE' : 'ADDRESS';
  const first = initial.find(row => row.kind === kind && row.isDefault) ?? initial.find(row => row.kind === kind);
  const [items, setItems] = useState(initial), [draft, setDraft] = useState<SaveDeliveryAddress | null>(() => creation ? {id: crypto.randomUUID(), kind, expectedVersion: 0, fields: blank(), makeDefault: false} : first ? savedDraft(first) : null), [base, setBase] = useState(() => creation ? JSON.stringify(draft) : first ? JSON.stringify(savedDraft(first)) : '');
  const [creating, setCreating] = useState(false), [creationDirty, setCreationDirty] = useState(false);
  const addTrigger = useRef<HTMLButtonElement>(null), creationState = useRef({dirty: false, busy: false});
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [errors, setErrors] = useState<Record<string, string>>({});
  const lock = useRef(false), form = useRef<HTMLFormElement>(null);
  const dirty = draft !== null && JSON.stringify(draft) !== base;
  const editable = has('geo.manage') && (!supplier || has('supplier.warehouse.manage'));
  useUnsavedChanges(dirty || busy);
  useEffect(() => { onDirtyChange(dirty || busy || creationDirty); return () => onDirtyChange(false); }, [dirty, busy, creationDirty, onDirtyChange]);
  function closeCreation() {
    if (creationState.current.busy || (creationState.current.dirty && !window.confirm('Отменить добавление склада?'))) return;
    setCreating(false); setCreationDirty(false);
  }
  const rows = items.filter(item => item.kind === kind);
  function edit(row?: DeliveryAddressSettingsItem) {
    if (busy || (dirty && !window.confirm('Есть несохранённые изменения. Открыть другой адрес?'))) return;
    const fields = row?.fields ?? { ...blank(), name: row?.label ?? '', cityId: row?.cityId ?? '' };
    const next: SaveDeliveryAddress = { id: row?.id ?? crypto.randomUUID(), kind, expectedVersion: row?.version ?? 0, fields, makeDefault: row?.isDefault ?? (!supplier && !rows.length) };
    setDraft(next); setBase(JSON.stringify(next)); setError(''); setErrors({});
    requestAnimationFrame(() => form.current?.querySelector<HTMLInputElement>('input')?.focus());
  }
  function change(key: keyof DeliveryAddressFields, value: string) {
    setDraft(current => current && ({ ...current, fields: { ...current.fields, [key]: value } }));
    setErrors(current => { const next = { ...current }; delete next[key]; return next; });
  }
  async function save() {
    if (!draft || !editable || lock.current) return;
    const parsed = saveDeliveryAddressSchema.safeParse(draft);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map(issue => [String(issue.path[1] ?? issue.path[0]), issue.path[1] === 'phone' ? 'Введите телефон с кодом страны, например +77001234567' : 'Заполните поле корректно'])));
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()); return;
    }
    lock.current = true; setBusy(true); onBusyChange?.(true); setError('');
    try {
      const updated = await api.saveDeliveryAddress(parsed.data); setItems(updated);
      if (creation) { onCreated?.(updated); return; }
      const row = updated.find(item => item.id === parsed.data.id);
      const next = row ? savedDraft(row) : null;
      setDraft(next); setBase(JSON.stringify(next)); notify(supplier ? 'Настройки склада сохранены' : 'Адрес доставки сохранён');
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Не удалось сохранить адрес. Введённые данные сохранены в форме.'); }
    finally { lock.current = false; setBusy(false); onBusyChange?.(false); }
  }
  async function reload() {
    if (busy || !window.confirm('Загрузить сохранённую версию? Изменения в форме будут сброшены.')) return;
    setBusy(true); try { setItems(await api.deliveryAddressSettings()); setDraft(null); setError(''); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Не удалось обновить адреса.'); } finally { setBusy(false); }
  }
  function field(key: keyof DeliveryAddressFields, label: string, required = false, maxLength = 160) {
    return <DmField label={label} required={required} validationState={errors[key] ? 'error' : 'none'} validationMessage={errors[key]}>
      <DmInput value={draft?.fields[key] ?? ''} disabled={busy || !editable} maxLength={maxLength} type={key === 'phone' ? 'tel' : 'text'} onChange={(_, data) => change(key, data.value)}/>
    </DmField>;
  }
  const Wrapper = creation ? 'div' : DmSurface;
  return <Wrapper className={creation ? styles.page : styles.surface}>
    {!creation && <div className={styles.toolbar}><DmHeading title={supplier ? 'Склады и отгрузка' : 'Адреса получения'}/><DmButton ref={addTrigger} disabled={busy || !editable} onClick={() => supplier ? setCreating(true) : edit()}>{supplier ? 'Добавить склад' : 'Добавить адрес'}</DmButton></div>}
    {!rows.length && <p className={styles.muted}>{supplier ? 'Добавьте склад и контакт сотрудника для передачи заказов.' : 'Добавьте адрес и контакт сотрудника, который принимает заказы.'}</p>}
    {!supplier && !!rows.length && <DmField label="Адрес получения"><DmFluentDropdown value={rows.find(row => row.id === draft?.id)?.label ?? 'Выберите адрес'} selectedOptions={draft ? [draft.id] : []} disabled={busy} onOptionSelect={(_, data) => { const row = rows.find(item => item.id === data.optionValue); if (row) edit(row); }}>{rows.map(row => <Option key={row.id} value={row.id} text={row.label}>{row.label}{row.isDefault ? ' · основной' : ''}</Option>)}</DmFluentDropdown></DmField>}
    {supplier && !!rows.length && <DmTable caption="Склады отправления" columns={[{ key: 'name', label: 'Склад' }, { key: 'address', label: 'Адрес' }, { key: 'contact', label: 'Контакт и отгрузка' }, { key: 'action', label: 'Действие' }]}>
      {rows.map(row => <tr key={row.id}><td data-label={supplier ? 'Склад' : 'Название'}><strong>{row.label}</strong>{row.isDefault && <p className={styles.muted}>Основной адрес</p>}</td>
        <td data-label="Адрес">{row.kind === 'WAREHOUSE' ? row.address : [row.city, row.address].filter(Boolean).join(', ')}</td><td data-label={supplier ? 'Контакт и отгрузка' : 'Получатель'}>{row.fields ? <div>{row.fields.contactName}<p>{row.fields.phone}</p>{row.fields.hours && <p className={styles.muted}>{row.fields.hours}</p>}</div> : <span className={styles.muted}>Заполните контакт и точный адрес</span>}</td>
        <td data-label="Действие"><DmButton disabled={busy || !editable} onClick={() => edit(row)} aria-label={`Изменить ${row.label}`}>Изменить</DmButton></td></tr>)}
    </DmTable>}
    <div className={sidebar ? styles.withSidebar : undefined}>
    {draft && <form ref={form} className={creation ? styles.page : styles.form} noValidate onSubmit={event => { event.preventDefault(); void save(); }} aria-label={creation ? 'Новый склад' : supplier ? 'Настройки склада' : 'Адрес доставки'}>
      <div className={styles.columns}><section className={styles.section} aria-label="Точный адрес">
        <h3>{supplier ? 'Адрес забора заказа' : 'Куда доставлять'}</h3>
        {field('name', supplier ? 'Название склада' : 'Название адреса', true)}
        {draft.fields.cityId && <p className={styles.muted}>{[cities.find(city => city.id === draft.fields.cityId)?.region?.country?.nameRu, cities.find(city => city.id === draft.fields.cityId)?.region?.nameRu].filter(Boolean).join(' · ')}</p>}
        {draft.expectedVersion > 0 && !rows.find(row => row.id === draft.id)?.fields && <p className={styles.muted}>Сохранённый адрес: {rows.find(row => row.id === draft.id)?.address}. Укажите улицу и дом отдельно.</p>}
        <DmField label="Город" required validationState={errors.cityId ? 'error' : 'none'} validationMessage={errors.cityId}><DmFluentDropdown placeholder="Выберите город" selectedOptions={draft.fields.cityId ? [draft.fields.cityId] : []} value={cities.find(city => city.id === draft.fields.cityId)?.nameRu ?? ''} disabled={busy || !editable} onOptionSelect={(_, data) => change('cityId', data.optionValue ?? '')}>{cities.map(city => <Option key={city.id} value={city.id} text={city.nameRu}>{city.nameRu}{city.region?.nameRu ? ` · ${city.region.nameRu}` : ''}</Option>)}</DmFluentDropdown></DmField>
        <div className={styles.addressRow}>{field('street', 'Улица', true)}{field('house', 'Дом', true, 40)}</div>
        <div className={styles.smallFields}>{field('building', 'Корпус', false, 40)}{field('entrance', supplier ? 'Вход / ворота' : 'Подъезд', false, 40)}{field('floor', 'Этаж', false, 20)}{field('office', supplier ? 'Помещение' : 'Офис', false, 40)}{field('intercom', 'Домофон', false, 40)}{field('postalCode', 'Индекс', false, 20)}</div>
      </section><section className={styles.section} aria-label={supplier ? 'Передача заказа' : 'Получение заказа'}>
        <h3>{supplier ? 'Передача заказа' : 'Получение заказа'}</h3>
        {field('contactName', supplier ? 'Ответственный за отгрузку' : 'Получатель', true)}
        {field('phone', 'Телефон', true, 16)}
        <DmField label={supplier ? 'Часы отгрузки' : 'Часы получения'}><DmTextarea value={draft.fields.hours} disabled={busy || !editable} maxLength={500} placeholder="Пн–Пт 10:00–18:00" onChange={(_, data) => change('hours', data.value)}/></DmField>
        <DmField label={supplier ? 'Как забрать заказ' : 'Комментарий курьеру'}><DmTextarea value={draft.fields.instructions} disabled={busy || !editable} maxLength={1000} onChange={(_, data) => change('instructions', data.value)}/></DmField>
        {!supplier && <DmCheckbox label="Использовать как основной адрес" checked={draft.makeDefault} disabled={busy || !editable} onChange={(_, data) => setDraft(current => current && ({ ...current, makeDefault: Boolean(data.checked) }))}/>}
        {supplier && <p className={styles.muted}>Часы отгрузки указываются по местному времени склада. Время ответа на новые заказы настраивается отдельно.</p>}
      </section></div>
      {error && <DmFeedback tone="danger" title="Не удалось сохранить" description={error} alert action={<DmButton disabled={busy} onClick={() => void reload()}>Загрузить сохранённую версию</DmButton>}/>}
      {busy && <LoadingState presentation="inline" label="Сохраняем адрес…"/>}
      <div className={styles.actions}><DmButton disabled={busy} onClick={() => { if (creation) { onCancel?.(); return; } if (!dirty || window.confirm('Отменить изменения адреса?')) { const current = rows.find(row => row.id === draft.id); const restored = current ? savedDraft(current) : null; setDraft(restored); setBase(JSON.stringify(restored)); setError(''); setErrors({}); } }}>Отмена</DmButton><DmButton appearance="primary" type="submit" disabled={busy || !editable || (!dirty && draft.expectedVersion > 0)}>{creation ? 'Добавить склад' : 'Сохранить'}</DmButton></div>
    </form>}
    {sidebar && <aside className={styles.sidebar} aria-label="Настройки доставки поставщика">{sidebar}</aside>}
    </div>
    {!creation && <DmDialog open={creating} title="Добавить склад" size="wide" mobileFullscreen onClosed={() => addTrigger.current?.focus()} onOpenChange={open => { if (!open) closeCreation(); }}>
      {creating && <WarehouseCreation cities={cities} state={creationState.current} onDirtyChange={setCreationDirty} onCancel={closeCreation} onCreated={updated => { setItems(updated); setCreating(false); setCreationDirty(false); if (!draft) { const added = updated.find(row => row.kind === kind && !items.some(old => old.id === row.id)); if (added) { setDraft(savedDraft(added)); setBase(JSON.stringify(savedDraft(added))); } } notify('Склад добавлен'); }}/>}
    </DmDialog>}
  </Wrapper>;
}

function WarehouseCreation({cities, state, onDirtyChange, onCreated, onCancel}: {cities: SettingsCity[]; state: {dirty: boolean; busy: boolean}; onDirtyChange: (dirty: boolean) => void; onCreated: (items: DeliveryAddressSettingsItem[]) => void; onCancel: () => void}) {
  const changed = useCallback((value: boolean) => { state.dirty = value; onDirtyChange(value); }, [state, onDirtyChange]);
  return <DeliveryAddressEditor initial={[]} cities={cities} creation onBusyChange={value => { state.busy = value; }} onCreated={onCreated} onCancel={onCancel} onDirtyChange={changed}/>;
}
