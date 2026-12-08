import {describe,expect,it,vi} from 'vitest';
import {cartDeliveryCities,cartDeliveryPoints,cartDeliveryQuote,saveShippingPackage,shippingPackage} from './cart-delivery';
import type {ClientTransport} from '../transport-contract';
describe('cart delivery transport',()=>{
  it('uses authenticated cart and supplier offer routes without client totals',async()=>{
    const get=vi.fn(),post=vi.fn(),transport={get,post} as unknown as ClientTransport;
    await shippingPackage(transport,'offer');await cartDeliveryCities(transport,'cart','Алматы');await cartDeliveryPoints(transport,'cart',1);
    const input={expectedVersion:2,toCityCode:1,destination:'Улица 10'};await cartDeliveryQuote(transport,'cart',input);
    expect(post).toHaveBeenCalledWith('/carts/cart/cdek-sandbox/quotes',input);
    expect(get).toHaveBeenCalledWith('/offers/offer/shipping-package');expect(get).toHaveBeenCalledWith('/carts/cart/cdek-sandbox/points?cityCode=1&purpose=receive');
    const pack={expectedVersion:0,package:{warehouseId:'warehouse',fromCityCode:1,fromCityName:'Алматы',unitsPerPackage:1,weight:1000,length:20,width:20,height:10}};
    await saveShippingPackage(transport,'offer',pack);expect(post).toHaveBeenCalledWith('/offers/offer/shipping-package',pack);
  });
});
