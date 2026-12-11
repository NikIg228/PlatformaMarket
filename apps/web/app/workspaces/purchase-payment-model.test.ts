import {describe,it,expect} from 'vitest';
import type {OrderWorkflowResponse,OrderProposalsResponse} from '@marketplace/schemas';
import {hasExpiredOrderProposal,isPaymentStage,purchasePaymentAmounts,purchasePaymentReview} from './purchase-payment-model';

const data={status:'CONFIRMED',order:{subtotalAmountMinor:'9007199254740993',currency:'KZT',deliveryRequest:{method:'SUPPLIER'}}} as OrderWorkflowResponse;
const proposals={state:'NONE',agreed:null} as OrderProposalsResponse;
describe('purchase payment presentation',()=>{
 it('uses agreed exact amounts including delivery, without floating conversion',()=>{
  const agreed={...proposals,state:'AGREED',agreed:{money:{goodsAmountMinor:'9007199254740993',deliveryAmountMinor:'7',totalAmountMinor:'9007199254741000',currency:'KZT'},proposal:{delivery:{method:'PICKUP'}}}} as OrderProposalsResponse;
  expect(purchasePaymentAmounts(data,agreed).totalAmountMinor).toBe('9007199254741000');
 });
 it('does not treat stored defaults as delivery consent',()=>{
  expect(purchasePaymentAmounts({...data,order:{...data.order,payableAmountMinor:'9007199254740993',deliveryAmountMinor:'0'}},proposals)).toMatchObject({deliveryAmountMinor:null,totalAmountMinor:null});
 });
 it('never invents free supplier delivery when terms are missing',()=>{
  expect(purchasePaymentAmounts(data,proposals).totalAmountMinor).toBeNull();
  expect(purchasePaymentAmounts({...data,order:{...data.order,deliveryRequest:{method:'PICKUP'}}},proposals).deliveryAmountMinor).toBeNull();
 });
 it('distinguishes delivery agreement, expiry and a pending proposal without hiding transfer recovery',()=>{
  const unpaid={...data,paymentStatus:'UNPAID',claims:[]} as OrderWorkflowResponse;
  expect(purchasePaymentReview(unpaid,proposals)).toBe('delivery');
  const expired={...unpaid,reservationState:{status:'EXPIRED'}} as OrderWorkflowResponse;
  expect(purchasePaymentReview(expired,proposals)).toBe('expired');
  expect(purchasePaymentReview(expired,{...proposals,state:'PENDING'})).toBe('proposal');
  expect(purchasePaymentReview({...expired,claims:[{status:'PENDING'}]} as OrderWorkflowResponse,proposals)).toBeNull();
  expect(purchasePaymentReview({...expired,paymentStatus:'PAID'},proposals)).toBeNull();
 });
 it('does not replace confirmation, cancellation or fulfillment pages',()=>{
  for(const status of ['CONFIRMED','AWAITING_PAYMENT'])expect(isPaymentStage({status})).toBe(true);
  for(const status of ['AWAITING_CONFIRMATION','CANCELLED','PAID','SHIPPED'])expect(isPaymentStage({status})).toBe(false);
  const part = { id:'part', amountMinor:'6000000', deliveryAmountMinor:'0', items:[] };
  expect(isPaymentStage({status:'AWAITING_PAYMENT',paidParts:[{...part,status:'PENDING'}]})).toBe(true);
  expect(isPaymentStage({status:'AWAITING_PAYMENT',paidParts:[{...part,status:'ACCEPTED'}]})).toBe(false);
 });
 it('shows expiry only when the latest proposal actually expired',()=>{
  const expired = {status:'EXPIRED'} as OrderProposalsResponse['proposals'][number];
  const discussed = {status:'DISCUSSED'} as OrderProposalsResponse['proposals'][number];
  expect(hasExpiredOrderProposal({state:'REVIEW_REQUIRED',proposals:[expired]})).toBe(true);
  expect(hasExpiredOrderProposal({state:'REVIEW_REQUIRED',proposals:[discussed,expired]})).toBe(false);
  expect(hasExpiredOrderProposal({state:'AGREED',proposals:[expired]})).toBe(false);
 });
});
