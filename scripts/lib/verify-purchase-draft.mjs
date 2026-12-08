import {randomUUID} from 'node:crypto';
export async function verifyPurchaseDraft({prisma,createBuyer,createCartWithItem,request,offerId,runId,assert}){
  const buyer=await createBuyer(97), foreign=await createBuyer(98);
  const basket=await createCartWithItem(buyer,offerId,1);
  const before=await prisma.cart.findUniqueOrThrow({where:{id:basket.id},include:{items:true}});
  await prisma.offerDeliveryOption.updateMany({where:{offerId},data:{status:'ARCHIVED'}});
  try {
    const unavailable=await request(`/carts/${basket.id}/items`,{method:'POST',identity:buyer,body:{offerId,quantity:1}});
    assert(unavailable.status===409,'Offer without delivery was purchasable');
    const rejected=await request(`/carts/${basket.id}/checkout`,{method:'POST',identity:buyer,body:{expectedVersion:before.version,idempotencyKey:runId+'-no-delivery'}});
    assert(rejected.status===409,'Existing cart bypassed delivery availability');
    assert(await prisma.checkout.count({where:{cartId:basket.id}})===0,'Delivery rejection left a checkout');
  } finally {await prisma.offerDeliveryOption.updateMany({where:{offerId},data:{status:'ACTIVE'}});}
  const body={requestId:randomUUID(),offerId,quantity:1};
  const route=`/buyers/${buyer.organizationId}/purchase-drafts`;
  for(const quantity of [0,-1,100.000001,101,1e12,0.0000001]) {
    assert((await request(route,{method:'POST',identity:buyer,body:{...body,requestId:randomUUID(),quantity}})).status===400,`Invalid draft quantity accepted: ${quantity}`);
  }
  assert((await request(route,{method:'POST',identity:foreign,body})).status===403,'Foreign buyer created a purchase draft');
  const [a,b]=await Promise.all([request(route,{method:'POST',identity:buyer,body}),request(route,{method:'POST',identity:buyer,body})]);
  assert(a.status===201&&b.status===201&&a.body.id===b.body.id,'Concurrent draft requests did not converge');
  const draft=a.body;
  for(const quantity of [0,-1,100.000001,101,1e12]) {
    assert((await request(`/carts/${draft.id}/items/${draft.items[0].id}`,{method:'PATCH',identity:buyer,body:{expectedVersion:draft.version,quantity}})).status===400,`Invalid update accepted: ${quantity}`);
    assert((await request(`/carts/${draft.id}/items`,{method:'POST',identity:buyer,body:{offerId,quantity}})).status===400,`Invalid add accepted: ${quantity}`);
  }
  const unchanged=await prisma.cart.findUniqueOrThrow({where:{id:draft.id},include:{items:true}});
  assert(unchanged.version===draft.version&&unchanged.items[0].quantity.eq(1),'Rejected quantity changed draft');
  const listed=await request(`/buyers/${buyer.organizationId}/carts`,{identity:buyer});
  assert(listed.status===200&&listed.body.some(cart=>cart.id===draft.id&&cart.status==='DRAFT'),'Draft missing from clinic list');
  assert((await request(`/buyers/${buyer.organizationId}/carts`,{identity:foreign})).status===403,'Foreign buyer listed clinic drafts');
  const boundary=await request(route,{method:'POST',identity:buyer,body:{...body,requestId:randomUUID()}});
  assert(boundary.status===201,'Boundary fixture draft was not created');
  const hundred=await request(`/carts/${boundary.body.id}/items/${boundary.body.items[0].id}`,{method:'PATCH',identity:buyer,body:{expectedVersion:boundary.body.version,quantity:100}});
  assert(hundred.status===200&&Number(hundred.body.items[0].quantity)===100,'Draft rejected inclusive limit100');
  await prisma.cartItem.update({where:{id:boundary.body.items[0].id},data:{quantity:101}});
  const validation=await request(`/carts/${boundary.body.id}/validate`,{method:'POST',identity:buyer});
  assert(validation.status===200&&validation.body.canCheckout===false,`Oversized draft validation: status=${validation.status}, canCheckout=${validation.body.canCheckout}`);
  const blocked=await request(`/carts/${boundary.body.id}/checkout`,{method:'POST',identity:buyer,body:{expectedVersion:hundred.body.version,idempotencyKey:`${runId}-over-limit`,deliveryRequest:{method:'PICKUP'}}});
  assert(blocked.status===409,'Legacy oversized draft reached checkout');
  assert(await prisma.inventoryReservation.count({where:{supplierOrderItem:{cartItemId:boundary.body.items[0].id}}})===0,'Invalid quantity reserved stock');
  assert(draft.status==='DRAFT'&&draft.id!==basket.id&&draft.items.length===1,'Draft reused active basket');
  assert((await request(`/carts/${draft.id}`,{identity:foreign})).status===403,'Foreign tenant read purchase draft');
  assert((await request(route,{method:'POST',identity:buyer,body:{...body,quantity:2}})).status===409,'Draft key reused with another quantity');
  assert(await prisma.inventoryReservation.count({where:{supplierOrderItem:{cartItemId:draft.items[0].id}}})===0,'Opening draft reserved stock');
  const checkout={expectedVersion:draft.version,idempotencyKey:`${runId}-purchase`,deliveryRequest:{method:'SUPPLIER',address:'Synthetic clinic address, building 20, floor 3'}};
  const sent=await request(`/carts/${draft.id}/checkout`,{method:'POST',identity:buyer,body:checkout});
  assert(sent.status===201&&sent.body.status==='COMPLETED',`Purchase checkout failed: ${JSON.stringify(sent.body)}`);
  const replay=await request(`/carts/${draft.id}/checkout`,{method:'POST',identity:buyer,body:checkout});
  assert(replay.status===201&&replay.body.id===sent.body.id,'Purchase replay duplicated checkout');
  const order=sent.body.supplierOrders[0];
  assert(order.deliveryRequest.address===checkout.deliveryRequest.address,'Delivery request lost in order');
  assert(await prisma.outboxEvent.count({where:{aggregateId:order.id,eventType:'SupplierOrderCreated'}})===1,'Supplier creation event missing or duplicated');
  const after=await prisma.cart.findUniqueOrThrow({where:{id:basket.id},include:{items:true}});
  assert(after.status==='ACTIVE'&&after.version===before.version&&after.items.length===before.items.length&&after.items[0].quantity.eq(before.items[0].quantity),'Purchase modified existing active basket');
  const role=await prisma.role.findFirstOrThrow({where:{organizationId:buyer.organizationId}});
  const permission=await prisma.permission.findUniqueOrThrow({where:{code:'order.approve'}});
  await prisma.rolePermission.create({data:{roleId:role.id,permissionId:permission.id}});
  const cancelled=await request(`/supplier-orders/${order.id}/workflow`,{method:'POST',identity:buyer,body:{action:'CANCEL',expectedVersion:order.version,idempotencyKey:randomUUID(),reason:'Finished isolated purchase check',transferNotMade:true}});
  assert(cancelled.status===201,'Purchase fixture cancellation did not restore stock');
  console.log('Purchase draft: isolated basket, concurrent replay, tenant denial, no early reserve, delivery persistence, checkout replay and supplier event PASS');
}
