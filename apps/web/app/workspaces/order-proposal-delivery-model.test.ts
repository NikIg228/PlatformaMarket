import {describe,it,expect} from 'vitest';
import {orderProposalDeliveryInputSchema} from '@marketplace/schemas';
import {proposalDelivery,type DeliveryDraft} from './order-proposal-delivery-model';
const base:DeliveryDraft={method:'SUPPLIER',address:'Clinic',origin:'Warehouse',ready:'2099-01-01T12:00',amount:'90071992547409.93',validUntil:'2099-01-02T18:00',terms:'Next day',service:'Supplier courier',weight:'100',length:'100',width:'100',height:'100'};
describe('proposal delivery input',()=>{
 it('keeps exact money and requires final delivery details',()=>{
  expect(orderProposalDeliveryInputSchema.parse(proposalDelivery(base))).toMatchObject({method:'SUPPLIER',amountMinor:'9007199254740993',destination:'Clinic',parcels:[{weightGrams:100,lengthMm:100,widthMm:100,heightMm:100}]});
  for(const patch of [{address:''},{origin:''},{service:''},{terms:''},{weight:'0'},{length:'-1'},{width:'NaN'},{height:'1.5'}])expect(orderProposalDeliveryInputSchema.safeParse(proposalDelivery({...base,...patch})).success).toBe(false);
 });
 it('rejects incomplete readiness and expired delivery validity',()=>{
  for(const ready of ['', '2099-01-01T','2099-01-01T25:00'])expect(()=>proposalDelivery({...base,ready})).toThrow();
  for(const validUntil of ['', '2000-01-01T12:00','2099-01-02T25:00'])expect(()=>proposalDelivery({...base,validUntil})).toThrow();
  expect(()=>proposalDelivery({...base,amount:'-1'})).toThrow();
 });
 it('does not manufacture a delivery charge for pickup',()=>{
  expect(orderProposalDeliveryInputSchema.parse(proposalDelivery({...base,method:'PICKUP',amount:'',validUntil:''}))).toEqual({method:'PICKUP',address:'Clinic',readyAt:new Date(base.ready).toISOString()});
 });
});
