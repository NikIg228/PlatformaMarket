import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactNode, type ReactElement } from 'react';
const state = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0, allowed: true, role: 'clinic', save: vi.fn(), notify: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => { const index = state.cursor++; if (!(index in state.slots)) state.slots[index] = typeof initial === 'function' ? initial() : initial; return [state.slots[index], (next: unknown) => { state.slots[index] = typeof next === 'function' ? next(state.slots[index]) : next; }]; },
  useRef: (value: unknown) => { const index = state.cursor++; if (!(index in state.slots)) state.slots[index] = { current: value }; return state.slots[index]; }, useEffect: () => {},
}));
vi.mock('./workspace', () => ({ useWorkspace: () => ({ api: { saveDeliveryAddress: state.save }, role: state.role }) }));
vi.mock('@fluentui/react-components', () => ({ Option: 'option' }));
vi.mock('@marketplace/ui', () => Object.fromEntries([
  ...['DmDialog', 'DmButton', 'DmCheckbox', 'DmField', 'DmFluentDropdown', 'DmInput', 'DmSurface', 'DmHeading', 'DmFeedback', 'DmTable', 'DmTextarea', 'LoadingState'].map(value => [value, value]),
  ['usePermissions', () => () => state.allowed], ['useSaveToast', () => state.notify], ['useUnsavedChanges', () => {}],
]));
import { DeliveryAddressEditor } from './delivery-address-editor';
import type { DeliveryAddressSettingsItem } from '@marketplace/schemas';
type Node = ReactElement<Record<string, unknown>>;
function nodes(value: ReactNode): Node[] { if (Array.isArray(value)) return value.flatMap(nodes); if (!isValidElement<Record<string, unknown>>(value)) return []; return [value, ...nodes(value.props.children as ReactNode)]; }
const id = '11111111-1111-4111-8111-111111111111';
const row: DeliveryAddressSettingsItem = { id, kind: 'ADDRESS', version: 1, label: 'Основной', cityId: id, city: 'Алматы', country: 'Казахстан', address: 'Абая, 10', code: null, isDefault: true, routingReady: false,
  fields: { name: 'Основной', cityId: id, street: 'Абая', house: '10', building: '', entrance: '', floor: '', office: '', intercom: '', postalCode: '', contactName: 'Получатель', phone: '+77001234567', hours: '', instructions: '' } };
const render = () => { state.cursor = 0; return nodes(DeliveryAddressEditor({ initial: [{...row, kind: state.role === 'supplier' ? 'WAREHOUSE' : 'ADDRESS'}], cities: [{ id, nameRu: 'Алматы' }], onDirtyChange: () => {} })); };
function fill(label: string, value: string) { const field = render().find(node => node.type === 'DmField' && node.props.label === label)!; (nodes(field.props.children as ReactNode)[0].props.onChange as Function)(null, { value }); }
async function submit() { (render().find(node => node.type === 'form')!.props.onSubmit as Function)({ preventDefault() {} }); await Promise.resolve(); await Promise.resolve(); }
describe('delivery address editor', () => {
  beforeEach(() => { state.slots = []; state.cursor = 0; state.allowed = true; state.role = 'clinic'; state.save.mockReset(); state.notify.mockReset(); vi.stubGlobal('requestAnimationFrame', (fn: Function) => fn()); });
  it('requires a house and valid contact before saving', async () => { fill('Дом', ''); await submit(); expect(state.save).not.toHaveBeenCalled(); expect(render().find(node => node.type === 'DmField' && node.props.label === 'Дом')?.props.validationState).toBe('error'); fill('Дом', '12'); expect(render().find(node => node.type === 'DmField' && node.props.label === 'Дом')?.props.validationState).toBe('none'); });
  it('retains edits after API failure and submits exact fields without coordinates', async () => { fill('Получатель', 'Новый получатель'); state.save.mockRejectedValueOnce(new Error('Не удалось сохранить')); await submit(); expect(render().some(node => node.type === 'DmFeedback')).toBe(true); expect(state.save.mock.calls[0][0]).not.toHaveProperty('latitude'); expect(state.save.mock.calls[0][0].fields.contactName).toBe('Новый получатель'); state.save.mockResolvedValue([{ ...row, version: 2, fields: { ...row.fields, contactName: 'Новый получатель' } }]); await submit(); expect(state.notify).toHaveBeenCalledOnce(); expect(render().find(node => node.type === 'DmButton' && node.props.children === 'Сохранить')?.props.disabled).toBe(true); });
  it('opens warehouse creation without replacing the selected unsaved draft', () => {
    state.role = 'supplier'; fill('Дом', '25');
    (render().find(node => node.type === 'DmButton' && node.props.children === 'Добавить склад')!.props.onClick as Function)();
    expect(render().find(node => node.type === 'DmDialog')?.props.open).toBe(true);
    const house = render().find(node => node.type === 'DmField' && node.props.label === 'Дом')!;
    expect(nodes(house.props.children as ReactNode)[0].props.value).toBe('25');
    (render().find(node => node.type === 'DmDialog')!.props.onOpenChange as Function)(false);
    expect(render().find(node => node.type === 'DmDialog')?.props.open).toBe(false);
    expect(nodes(render().find(node => node.type === 'DmField' && node.props.label === 'Дом')!.props.children as ReactNode)[0].props.value).toBe('25');
  });
  it('preserves the selected draft when a new warehouse is added', () => {
    state.role = 'supplier'; fill('Дом', '25');
    (render().find(node => node.type === 'DmButton' && node.props.children === 'Добавить склад')!.props.onClick as Function)();
    const child = render().find(node => typeof node.props.onCreated === 'function')!;
    (child.props.onCreated as Function)([{...row, kind:'WAREHOUSE'}, {...row, id:'22222222-2222-4222-8222-222222222222', kind:'WAREHOUSE',label:'Новый'}]);
    expect(render().find(node => node.type === 'DmDialog')?.props.open).toBe(false);
    expect(nodes(render().find(node => node.type === 'DmField' && node.props.label === 'Дом')!.props.children as ReactNode)[0].props.value).toBe('25');
  });
  it('keeps creation open while saving or when discard is declined', () => {
    state.role = 'supplier';
    (render().find(node => node.type === 'DmButton' && node.props.children === 'Добавить склад')!.props.onClick as Function)();
    const child = render().find(node => typeof node.props.onCreated === 'function')!;
    const pending = child.props.state as {dirty: boolean; busy: boolean};
    const confirm = vi.fn(() => false); vi.stubGlobal('window', {confirm});
    pending.busy = true;
    (render().find(node => node.type === 'DmDialog')!.props.onOpenChange as Function)(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(render().find(node => node.type === 'DmDialog')?.props.open).toBe(true);
    pending.busy = false; pending.dirty = true;
    (render().find(node => node.type === 'DmDialog')!.props.onOpenChange as Function)(false);
    expect(confirm).toHaveBeenCalledOnce();
    expect(render().find(node => node.type === 'DmDialog')?.props.open).toBe(true);
  });
  it('prevents writes for a read-only member', async () => { state.allowed = false; await submit(); expect(state.save).not.toHaveBeenCalled(); expect(render().find(node => node.type === 'DmButton' && node.props.children === 'Сохранить')?.props.disabled).toBe(true); });
});
