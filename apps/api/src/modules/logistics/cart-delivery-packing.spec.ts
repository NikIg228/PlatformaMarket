import { describe, expect, it } from 'vitest';
import { shippingParcels } from './cart-delivery-packing';
import { shippingPackageSchema } from '@marketplace/schemas';
const pack={warehouseId:'11111111-1111-4111-8111-111111111111',fromCityCode:1,fromCityName:'Алматы',unitsPerPackage:10,weight:1000,length:20,width:10,height:5};
describe('transport packing',()=>{
  it('uses whole boxes including the partially filled last box',()=>{
    expect(shippingParcels([{quantity:'21',package:pack}])).toEqual(Array(3).fill({weight:1000,length:20,width:10,height:5}));
  });
  it('does not add dimensions or merge different goods into invented parcels',()=>{
    expect(shippingParcels([{quantity:'10',package:pack},{quantity:'1',package:{...pack,length:30}}])).toHaveLength(2);
  });
  it('rejects fractional, empty, nonpositive and excessive parcels',()=>{
    for(const quantity of ['0','-1','0.5','201']) expect(()=>shippingParcels([{quantity,package:pack}])).toThrow();
    expect(()=>shippingParcels([])).toThrow();
  });
  it('requires physical dimensions, units and a supplier origin',()=>{
    for(const value of [{...pack,weight:0},{...pack,length:301},{...pack,unitsPerPackage:0},{...pack,warehouseId:''}]) expect(shippingPackageSchema.safeParse(value).success).toBe(false);
  });
  it('packs full cartons and the remainder using the smaller declared box',()=>{
    const result=shippingParcels([{quantity:'21',package:{...pack,alternatives:[{unitsPerPackage:1,weight:100,length:4,width:3,height:2}]}}]);
    expect(result).toEqual([{weight:1000,length:20,width:10,height:5},{weight:1000,length:20,width:10,height:5},{weight:100,length:4,width:3,height:2}]);
    expect(()=>shippingParcels([{quantity:'1',package:{...pack,enabled:false}}])).toThrow('отключил');
  });
  it('rejects ambiguous box capacities and invalid alternative dimensions',()=>{
    expect(shippingPackageSchema.safeParse({...pack,alternatives:[{...pack}]}).success).toBe(false);
    const box={unitsPerPackage:10,weight:100,length:4,width:3,height:2};
    expect(shippingPackageSchema.safeParse({...pack,alternatives:[box]}).success).toBe(false);
    expect(shippingPackageSchema.safeParse({...pack,alternatives:[{...box,unitsPerPackage:1,height:0}]}).success).toBe(false);
    expect(shippingPackageSchema.safeParse({...pack,alternatives:[{...box,unitsPerPackage:1}],enabled:false}).success).toBe(true);
  });
});
