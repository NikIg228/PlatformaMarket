import {afterEach,describe,it,expect,vi} from 'vitest';
import {MarketplaceApiClient} from './index';
afterEach(()=>vi.restoreAllMocks());
describe('purchase entry client',()=>{
  it('keeps draft identity and delivery in typed requests without changing the basket endpoint',async()=>{
    const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>new Response('{}',{status:200}));
    const api=new MarketplaceApiClient('http://localhost:4012/api',{});
    const draft={requestId:'27171aca-87e6-42ec-9b63-110dfb83a286',offerId:'37171aca-87e6-42ec-9b63-110dfb83a286',quantity:2};
    await api.createPurchaseDraft('buyer',draft);await api.getCart('draft');
    const checkout={expectedVersion:3,idempotencyKey:'purchase:draft',deliveryRequest:{method:'SUPPLIER' as const,address:'Long clinic address'}};
    await api.checkoutCart('draft',checkout);
    expect(fetch.mock.calls.map(call=>String(call[0]))).toEqual(['http://localhost:4012/api/buyers/buyer/purchase-drafts','http://localhost:4012/api/carts/draft','http://localhost:4012/api/carts/draft/checkout']);
    expect(fetch.mock.calls[0][1]?.body).toBe(JSON.stringify(draft));expect(fetch.mock.calls[2][1]?.body).toBe(JSON.stringify(checkout));
  });
});
