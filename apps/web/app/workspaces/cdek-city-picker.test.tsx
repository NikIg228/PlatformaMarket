import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {isValidElement,type ReactElement,type ReactNode} from 'react';
const h=vi.hoisted(()=>({slots:[] as unknown[],cursor:0,effects:[] as (()=>void)[],cleanups:new Map<number,()=>void>()}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),
  useState:(initial:unknown)=>{const i=h.cursor++;if(!(i in h.slots))h.slots[i]=initial;return [h.slots[i],(value:unknown)=>{h.slots[i]=typeof value==='function'?value(h.slots[i]):value;}];},
  useRef:(initial:unknown)=>{const i=h.cursor++;if(!(i in h.slots))h.slots[i]={current:initial};return h.slots[i];},
  useEffect:(effect:()=>void|(()=>void),deps:unknown[])=>{const i=h.cursor++,old=h.slots[i] as unknown[]|undefined;if(!old||deps.some((x,j)=>!Object.is(x,old[j]))){h.slots[i]=deps;h.effects.push(()=>{h.cleanups.get(i)?.();const clean=effect();if(clean)h.cleanups.set(i,clean);});}},
}));
vi.mock('@fluentui/react-components',()=>({Option:'option'}));
vi.mock('@marketplace/ui',()=>({DmButton:'button',DmField:'field',DmCombobox:'combobox',LoadingState:'loading'}));
import {CdekCityPicker} from './cdek-city-picker';
type Node=ReactElement<Record<string,unknown>>;
const nodes=(value:ReactNode):Node[]=>Array.isArray(value)?value.flatMap(nodes):isValidElement<Record<string,unknown>>(value)?[value,...nodes(value.props.children as ReactNode)]:[];
const search=vi.fn(),changed=vi.fn();
let selected:{code:number;city:string}|null=null;
const render=()=>{h.cursor=0;const tree=nodes(CdekCityPicker({label:'Город получения',value:selected,search,onChange:value=>{selected=value;changed(value);}}));for(const effect of h.effects.splice(0))effect();return tree;};
const type=(value:string)=>{const tree=render();(tree.find(x=>x.type==='combobox')!.props.onChange as (e:unknown)=>void)({target:{value}});render();};
describe('single carrier city autocomplete',()=>{
  beforeEach(()=>{h.slots=[];h.cursor=0;h.effects=[];h.cleanups.clear();selected=null;search.mockReset();changed.mockReset();vi.useFakeTimers();});
  afterEach(()=>{for(const clean of h.cleanups.values())clean();vi.useRealTimers();});
  it('debounces search and binds a selection to the provider city code',async()=>{
    search.mockResolvedValue([{code:4756,city:'Алматы',region:'Алматы'}]);type('Ал');type('Алматы');
    await vi.advanceTimersByTimeAsync(360);const tree=render();expect(search).toHaveBeenCalledTimes(1);
    (tree.find(x=>x.type==='combobox')!.props.onOptionSelect as (e:null,data:unknown)=>void)(null,{optionValue:'4756'});
    render();expect(selected?.code).toBe(4756);type('Астана');expect(selected).toBeNull();
  });
  it('ignores stale city suggestions and preserves text on retry',async()=>{
    let resolve!:(value:unknown)=>void;search.mockImplementationOnce(()=>new Promise(done=>resolve=done));type('Алматы');await vi.advanceTimersByTimeAsync(360);
    type('Астана');resolve([{code:1,city:'Алматы'}]);await Promise.resolve();expect(render().some(x=>x.type==='option')).toBe(false);
    search.mockRejectedValue(new Error('offline'));await vi.advanceTimersByTimeAsync(360);const tree=render();
    expect(tree.find(x=>x.type==='combobox')!.props.value).toBe('Астана');expect(tree.some(x=>x.type==='button'&&x.props.children==='Повторить поиск')).toBe(true);
  });
});
