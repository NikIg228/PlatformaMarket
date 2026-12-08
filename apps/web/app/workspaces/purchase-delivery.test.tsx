import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {isValidElement,type ReactElement,type ReactNode} from 'react';
const h=vi.hoisted(()=>({slots:[] as unknown[],cursor:0,effects:[] as (()=>void)[],cleanups:new Map<number,()=>void>(),quote:vi.fn(),changed:vi.fn()}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),
  useState:(initial:unknown)=>{const i=h.cursor++;if(!(i in h.slots))h.slots[i]=initial;return [h.slots[i],(value:unknown)=>{h.slots[i]=typeof value==='function'?value(h.slots[i]):value;}];},
  useRef:(initial:unknown)=>{const i=h.cursor++;if(!(i in h.slots))h.slots[i]={current:initial};return h.slots[i];},
  useEffect:(effect:()=>void|(()=>void),deps:unknown[])=>{const i=h.cursor++,old=h.slots[i] as unknown[]|undefined;if(!old||deps.some((x,j)=>!Object.is(x,old[j]))){h.slots[i]=deps;h.effects.push(()=>{h.cleanups.get(i)?.();const clean=effect();if(clean)h.cleanups.set(i,clean);});}},
}));
const api={cartDeliveryQuote:h.quote,cartDeliveryPoints:vi.fn(),cartDeliveryCities:vi.fn()};
vi.mock('./workspace',()=>({useWorkspace:()=>({api})}));
vi.mock('@fluentui/react-components',()=>({Option:'option'}));
vi.mock('@marketplace/ui',()=>({DmButton:'button',DmField:'field',DmInput:'input',DmDropdown:'select',DmFeedback:'feedback',LoadingState:'loading',formatMoney:(value:string)=>value}));
import {PurchaseDelivery} from './purchase-delivery';
type Node=ReactElement<Record<string,unknown>>;
const nodes=(value:ReactNode):Node[]=>Array.isArray(value)?value.flatMap(nodes):isValidElement<Record<string,unknown>>(value)?[value,...nodes(value.props.children as ReactNode)]:[];
let version=1;
const render=()=>{h.cursor=0;const tree=nodes(PurchaseDelivery({cartId:'cart',version,disabled:false,onChange:h.changed}));for(const effect of h.effects.splice(0))effect();return tree;};
const fill=()=>{let tree=render();(tree.find(x=>typeof x.type==='function')!.props.onChange as (v:unknown)=>void)({code:2,city:'Астана'});tree=render();(tree.find(x=>x.type==='input')!.props.onChange as (e:null,v:{value:string})=>void)(null,{value:'Улица 10'});render();};
const quote={id:'quote',mode:'sandbox',payable:false,cartVersion:1,expiresAt:new Date(Date.now()+900000).toISOString(),destination:'Улица 10',fromCityName:'Алматы',packages:[{weight:1000,length:20,width:10,height:5}],tariffs:[{code:1,name:'До двери',amountMinor:'240000',minDays:2,maxDays:3}]};
describe('purchase carrier interactions',()=>{
  beforeEach(()=>{h.slots=[];h.cursor=0;h.effects=[];h.cleanups.clear();version=1;h.quote.mockReset();h.changed.mockReset();vi.useFakeTimers();});
  afterEach(()=>{for(const cleanup of h.cleanups.values())cleanup();vi.useRealTimers();});
  it('waits for city and address; requires an explicit tariff choice',async()=>{
    h.quote.mockResolvedValue(quote);render();await vi.advanceTimersByTimeAsync(1000);expect(h.quote).not.toHaveBeenCalled();fill();await vi.advanceTimersByTimeAsync(710);let tree=render();expect(h.changed).not.toHaveBeenCalledWith(expect.objectContaining({tariffCode:1}));
    const tariff=tree.find(x=>x.type==='button'&&x.props['aria-pressed']===false)!;(tariff.props.onClick as ()=>void)();expect(h.changed).toHaveBeenLastCalledWith({quote,tariffCode:1});
    version=2;render();expect(h.changed).toHaveBeenLastCalledWith(null);
  });
  it('ignores the old response after destination changes',async()=>{
    let resolve!:(value:unknown)=>void;h.quote.mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));fill();await vi.advanceTimersByTimeAsync(710);
    let tree=render();(tree.find(x=>x.type==='input')!.props.onChange as (e:null,v:{value:string})=>void)(null,{value:'Другой адрес 20'});render();resolve(quote);await Promise.resolve();tree=render();expect(tree.some(x=>x.props['aria-pressed']===false)).toBe(false);
  });
  it('retains input on failure and offers recalculation',async()=>{
    h.quote.mockRejectedValue(new Error('СДЭК недоступен'));fill();await vi.advanceTimersByTimeAsync(710);const tree=render();expect(tree.find(x=>x.type==='input')?.props.value).toBe('Улица 10');expect(tree.some(x=>x.type==='button'&&x.props.children==='Пересчитать доставку')).toBe(true);expect(h.changed).toHaveBeenLastCalledWith(null);
  });
});
