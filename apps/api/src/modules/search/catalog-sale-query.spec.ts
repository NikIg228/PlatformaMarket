import {describe,it,expect} from 'vitest';
import {catalogSaleJoin} from './catalog-sale-query';
const input={buyerOrganizationId:'buyer',q:'',sort:'RELEVANCE' as const,offset:0,limit:24,deliveryMethod:'CDEK' as const};
describe('carrier filter commercial aggregates',()=>{
  it('restricts price and stock aggregates to ready offers without casting the carrier into the legacy enum',()=>{
    const query=catalogSaleJoin(input,['supplier'],false,['ready-offer']);
    expect(query.values).toContain('ready-offer');
    expect(query.sql).not.toContain('::"DeliveryMethod"');
    expect(query.sql).toContain('o.id IN');
  });
  it('returns no commercial aggregate when no offer supports the carrier',()=>{
    expect(catalogSaleJoin(input,['supplier'],false,[]).sql).toContain('FALSE');
  });
});

it.each([false, true])('scopes fresh stock to the selected city and warehouse (storefront: %s)', storefront => {
  const query = catalogSaleJoin({ ...input, cityId: 'selected-city', warehouseId: 'selected-warehouse' }, ['supplier'], storefront, ['ready-offer']);
  const available = query.sql.split('AS available').at(-2)!;
  expect(available).toContain('AND w."cityId" =');
  expect(available).toContain('AND ib."warehouseId" =');
  expect(query.values).toContain('selected-city');
  expect(query.values).toContain('selected-warehouse');
});

it('uses the delivery city for stock and audience without filtering the catalogue to local offers', () => {
  const query = catalogSaleJoin({ ...input, deliveryMethod: undefined, deliveryCityId: 'delivery-city' }, ['supplier']);
  expect(query.sql).toContain('AND w."cityId" =');
  expect(query.sql).toContain('pub."allowedCityIds"');
  expect(query.sql).not.toContain("'NATIONWIDE','CARRIER','MARKETPLACE_LOGISTICS'");
  expect(query.values).toContain('delivery-city');
});
