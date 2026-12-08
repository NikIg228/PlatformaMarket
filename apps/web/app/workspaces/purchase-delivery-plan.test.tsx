import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
import {isValidElement,type ReactNode,type ReactElement} from 'react';
import type {CartResponse} from '@marketplace/schemas';
const h=vi.hoisted(()=>({slots:[] as unknown[],cursor:0,effects:[] as (()=>void)[],cleanups:new Map<number,()=>void>(),availability:vi.fn(),quote:vi.fn(),changed:vi.fn()}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),
  useState:(initial:unknown)=>{const i=h.cursor++;if(!(i in h.slots))h.slots[i]=initial;return [h.slots[i],(value:unknown)=>{h.slots[i]=typeof value==='function'?value(h.slots[i]):value;}];},
  useRef:(initial:unknown)=>{const i=h.cursor++;if(!(i in h.slots))h.slots[i]={current:initial};return h.slots[i];},
  useMemo:(fn:()=>unknown,deps:unknown[])=>{const i=h.cursor++,old=h.slots[i] as {deps:unknown[];value:unknown}|undefined;if(!old||deps.some((x,j)=>!Object.is(x,old.deps[j])))h.slots[i]={deps,value:fn()};return (h.slots[i] as {value:unknown}).value;},
  useEffect:(effect:()=>void|(()=>void),deps:unknown[])=>{const i=h.cursor++,old=h.slots[i] as unknown[]|undefined;if(!old||deps.some((x,j)=>!Object.is(x,old[j]))){h.slots[i]=deps;h.effects.push(()=>{h.cleanups.get(i)?.();const clean=effect();if(clean)h.cleanups.set(i,clean);});}},
}));
const api={cartDeliveryAvailability:h.availability,cartDeliveryQuote:h.quote,cartDeliveryPoints:vi.fn(),cartDeliveryCities:vi.fn()};
vi.mock('./workspace',()=>({useWorkspace:()=>({api,organizationId:'buyer'})}));
vi.mock('./cdek-city-picker',()=>({CdekCityPicker:'city'}));
vi.mock('@marketplace/ui',()=>({DmButton:'button',DmField:'field',DmInput:'input',DmDropdown:'select',DmHeading:'heading',DmFeedback:'feedback',LoadingState:'loading',formatMoney:(value:string)=>value}));
import {PurchaseDeliveryPlan} from './purchase-delivery-plan';
type Node=ReactElement<Record<string,unknown>>;
const nodes=(value:ReactNode):Node[]=>Array.isArray(value)?value.flatMap(nodes):isValidElement<Record<string,unknown>>(value)?[value,...nodes(value.props.children as ReactNode)]:[];
let cart:CartResponse;
const render=()=>{h.cursor=0;const tree=nodes(PurchaseDeliveryPlan({cart,disabled:false,onChange:h.changed}));for(const effect of h.effects.splice(0))effect();return tree;};
const change=(node:Node,value:string)=>(node.props.onChange as (event:null,data:{value:string})=>void)(null,{value});
describe('common carrier delivery form',()=>{
  beforeEach(()=>{h.slots=[];h.cursor=0;h.effects=[];h.cleanups.clear();h.changed.mockReset();h.quote.mockReset();vi.useFakeTimers();vi.stubGlobal('sessionStorage',{getItem:()=>null,setItem:vi.fn()});
    cart={id:'cart',version:1,items:['a','b'].map(id=>({offerId:id,offer:{supplierOrganizationId:id,supplier:{organization:{displayName:id}}}}))} as CartResponse;
    h.availability.mockResolvedValue({cartVersion:1,common:['CDEK','PICKUP'],items:['a','b'].map(id=>({offerId:id,supplierOrganizationId:id,name:id,warehouseId:id,methods:['CDEK','PICKUP'],cdekReason:null}))});
    h.quote.mockImplementation(async(_id:string,input:{offerIds:string[]})=>({id:input.offerIds[0],cartVersion:1,fromCityName:'Алматы',expiresAt:new Date(Date.now()+900000).toISOString(),tariffs:[{code:1,name:'Посылка',amountMinor:'9007199254740993',minDays:2,maxDays:4}]}));
  });
  afterEach(()=>{for(const clean of h.cleanups.values())clean();vi.useRealTimers();vi.unstubAllGlobals();});
  it('uses one destination for separate shipments and waits for every explicit tariff choice',async()=>{
    render();await vi.advanceTimersByTimeAsync(0);let tree=render();change(tree.find(x=>x.type==='select')!,'CDEK');tree=render();
    (tree.find(x=>x.type==='city')!.props.onChange as (v:unknown)=>void)({code:1,city:'Алматы'});change(tree.find(x=>x.type==='input')!,'Алматы, улица 10');render();await vi.advanceTimersByTimeAsync(710);tree=render();
    expect(h.quote).toHaveBeenCalledTimes(2);expect(h.quote.mock.calls.map(x=>x[1].offerIds)).toEqual([['a'],['b']]);
    const buttons=tree.filter(x=>x.type==='button'&&x.props['aria-pressed']===false);
    (buttons[0].props.onClick as ()=>void)();render();expect(h.changed).toHaveBeenLastCalledWith(null);
    (buttons[1].props.onClick as ()=>void)();render();expect(h.changed).toHaveBeenLastCalledWith(expect.objectContaining({amountMinor:'18014398509481986',plan:expect.arrayContaining([expect.objectContaining({offerIds:['a']}),expect.objectContaining({offerIds:['b']})])}));
    cart={...cart,version:2};render();expect(h.changed).toHaveBeenLastCalledWith(null);
  });
  it('does not turn pickup into a carrier quote',async()=>{
    render();await vi.advanceTimersByTimeAsync(0);const tree=render();change(tree.find(x=>x.type==='select')!,'PICKUP');render();
    expect(h.changed).toHaveBeenLastCalledWith(expect.objectContaining({amountMinor:'0',plan:[{offerIds:['a'],request:{method:'PICKUP'}},{offerIds:['b'],request:{method:'PICKUP'}}]}));
    expect(h.quote).not.toHaveBeenCalled();
  });
});
