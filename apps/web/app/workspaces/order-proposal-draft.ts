import {orderProposalDraftSchema, type OrderProposalDraft, type OrderProposalCommand} from '@marketplace/schemas';
import type {ConfirmableOrder,OrderConfirmationDecision} from '../../../supplier-web/app/order-confirmation-model';
export type ProposalCommandInput = OrderProposalCommand extends infer C ? C extends OrderProposalCommand ? Omit<C,'idempotencyKey'> : never : never;

export function proposalFromDecisions(order:ConfirmableOrder, decisions:OrderConfirmationDecision[], delivery:OrderProposalDraft['delivery']):OrderProposalDraft {
  if(decisions.length!==order.items.length || new Set(decisions.map(item=>item.itemId)).size!==order.items.length)
    throw new Error('Проверьте решение по каждой позиции заказа.');
  return orderProposalDraftSchema.parse({lines:order.items.map(item=>{
    const decision=decisions.find(candidate=>candidate.itemId===item.id);
    if(!decision || !item.offerId || !item.warehouseId) throw new Error('Обновите заказ: данные товара или склада недоступны.');
    return {lineId:item.id,sourceItemId:item.id,offerId:item.offerId,warehouseId:item.warehouseId,
      quantity:String(decision.acceptedQuantity),unitPriceMinor:item.unitPriceMinor,giftForLineId:decision.acceptedQuantity===0?null:item.giftForItemId??null,
      reasonCode:decision.reasonCode,
      priceTerms:decision.reason??'',readyAt:delivery.readyAt};
  }),delivery,terms:decisions.flatMap(item=>item.reason?[item.reason]:[]).join('\n').slice(0,4000)});
}

export function deliveryMinor(value:string):string|null {
  if(!/^\d{1,18}([.,]\d{1,2})?$/.test(value.trim()))return null;
  const [major,fraction='']=value.trim().replace(',','.').split('.');
  return (BigInt(major)*BigInt(100)+BigInt(fraction.padEnd(2,'0'))).toString();
}
