import {describe,it,expect} from 'vitest';
import {deliveryMinor,proposalFromDecisions} from './order-proposal-draft';
import type {ConfirmableOrder} from '../../../supplier-web/app/order-confirmation-model';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const order:ConfirmableOrder={id:id(1),orderNumber:'test',currency:'KZT',subtotalAmountMinor:'36028797018963972',items:[{id:id(2),offerId:id(3),warehouseId:id(4),quantity:'4',unitPriceMinor:'9007199254740993',offer:{productVariant:{product:{canonicalName:'Test'}}}}]};
const delivery={method:'PICKUP' as const,address:'Test warehouse',readyAt:'2026-11-23T10:00:00Z'};
describe('confirmation proposal',()=>{
 it('keeps source IDs and exact money while reducing quantity',()=>{
   const result=proposalFromDecisions(order,[{itemId:id(2),acceptedQuantity:2,reason:'Two available'}],delivery);
   expect(result.lines[0]).toMatchObject({sourceItemId:id(2),lineId:id(2),offerId:id(3),warehouseId:id(4),quantity:'2',unitPriceMinor:'9007199254740993',priceTerms:'Two available'});
   expect(result.delivery).toEqual(delivery);
 });
 it('rejects incomplete, duplicate and foreign decisions',()=>{
   expect(()=>proposalFromDecisions(order,[],delivery)).toThrow();
   expect(()=>proposalFromDecisions(order,[{itemId:id(9),acceptedQuantity:1}],delivery)).toThrow();
   expect(()=>proposalFromDecisions({...order,items:[...order.items,{...order.items[0],id:id(5)}]},[{itemId:id(2),acceptedQuantity:1},{itemId:id(2),acceptedQuantity:1}],delivery)).toThrow();
 });
 it('parses delivery money exactly, including free delivery',()=>{
   expect(deliveryMinor('90071992547409,93')).toBe('9007199254740993');
   expect(deliveryMinor('0')).toBe('0');
   for(const input of ['','-1','1e3','1.123','NaN'])expect(deliveryMinor(input)).toBeNull();
 });
 it('keeps removed gift source lines without linking them to a removed parent',()=>{
   const parent={...order.items[0],id:id(5)};
   const gift={...order.items[0],id:id(6),unitPriceMinor:'0',giftForItemId:parent.id,quantity:'200'};
   const result=proposalFromDecisions({...order,items:[...order.items,parent,gift]},[{itemId:id(2),acceptedQuantity:2,reason:'Reduced'},{itemId:parent.id,acceptedQuantity:0,reason:'Unavailable'},{itemId:gift.id,acceptedQuantity:0,reason:'Parent removed'}],delivery);
   expect(result.lines[2]).toMatchObject({sourceItemId:gift.id,quantity:'0',unitPriceMinor:'0',giftForLineId:null});
 });
 it('preserves promotional gifts above the purchased quantity limit',()=>{
   const gift={...order.items[0],id:id(6),unitPriceMinor:'0',giftForItemId:id(2),quantity:'200'};
   const result=proposalFromDecisions({...order,items:[...order.items,gift]},[{itemId:id(2),acceptedQuantity:2},{itemId:gift.id,acceptedQuantity:200}],delivery);
   expect(result.lines[1]).toMatchObject({quantity:'200',giftForLineId:id(2),unitPriceMinor:'0'});
 });
});
