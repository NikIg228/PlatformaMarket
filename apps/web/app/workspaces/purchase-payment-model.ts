import type {OrderWorkflowResponse, OrderProposalsResponse} from '@marketplace/schemas';

export function isPaymentStage(data: Pick<OrderWorkflowResponse,'status'|'paidParts'>) {
  return ['CONFIRMED','AWAITING_PAYMENT'].includes(data.status) && !data.paidParts?.some(part=>part.status==='ACCEPTED');
}

export function purchasePaymentAmounts(data: OrderWorkflowResponse, proposals: OrderProposalsResponse) {
  const agreed = proposals.agreed;
  if (agreed) return {...agreed.money, delivery: agreed.proposal.delivery};
  return {goodsAmountMinor:data.order.subtotalAmountMinor, deliveryAmountMinor:null,
    totalAmountMinor:null, currency:data.order.currency, delivery:null};
}

export function hasExpiredOrderProposal({state, proposals}: Pick<OrderProposalsResponse, 'state' | 'proposals'>) {
  return state === 'REVIEW_REQUIRED' && proposals[0]?.status === 'EXPIRED';
}

export function purchasePaymentReview(data: OrderWorkflowResponse, proposals: OrderProposalsResponse) {
  if (data.manualInvoiceReservation) {
    if (proposals.state === 'PENDING') return 'proposal';
    return null;
  }
  if(data.paymentStatus !== 'UNPAID' || data.claims.length) return null;
  if(proposals.state === 'PENDING') return 'proposal';
  if(['DUE','EXPIRED'].includes(data.reservationState?.status ?? '') || proposals.state === 'REVIEW_REQUIRED') return 'expired';
  if(!proposals.agreed) return 'delivery';
  if(proposals.agreed.deliveryValidUntil && Date.parse(proposals.agreed.deliveryValidUntil) <= Date.parse(proposals.serverNow)) return 'expired';
  return null;
}
