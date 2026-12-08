import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { quoteOfferPromotion } from "./checkout-promotions";
import { applyAcceptedProposal } from "../commerce/order-proposal-acceptance";
vi.mock("../../platform/config/environment", () => ({environment:()=>({DEPLOYMENT_PROFILE:"go_live"})}));
const d = (n:number) => new Prisma.Decimal(n);
describe("derived order quantities", () => {
  const input = {offerId:"offer",supplierOrganizationId:"supplier",buyerOrganizationId:"buyer",source:"BASE",unitPriceMinor:"100",currency:"KZT",quantity:100,balanceId:null,lotId:null};
  const promotion = {kind:"BUY_X_GET_Y",approvedRevision:1,termsRevision:1,quantityLimit:d(1000),claimedQuantity:d(0),minimumQuantity:d(1),baseAmountMinor:d(100),currency:"KZT",buyQuantity:d(1),giftQuantity:d(2)};
  it("retains the full gift above100 when the purchased quantity is within100", async () => {
    const gift = {id:"gift",publication:{},productVariant:{product:{canonicalName:"Подарок"}},inventoryBalances:[{quantityAvailable:d(500),lots:[],_count:{lots:0}}]};
    const db = {promotion:{findMany:vi.fn().mockResolvedValue([{...promotion,endsAt:new Date(Date.now()+3600000)}])},supplierOffer:{findFirst:vi.fn().mockResolvedValue(gift)}};
    const result = await quoteOfferPromotion(db as never,input);
    expect(result?.gift?.quantity).toBe("200");
    expect(result?.snapshot.gift?.quantity).toBe("200");
  });
  it("counts the existing order claim once when recovering its reservation", async () => {
    const gift = {id:"gift",publication:{},productVariant:{product:{canonicalName:"Подарок"}},inventoryBalances:[{quantityAvailable:d(500),lots:[],_count:{lots:0}}]};
    const receipt = {metadata:{quantity:"100",revision:1,released:false}};
    const db = {promotion:{findMany:vi.fn().mockResolvedValue([{...promotion,id:"promotion",quantityLimit:d(100),claimedQuantity:d(100),endsAt:new Date(Date.now()+3600000)}])},supplierOffer:{findFirst:vi.fn().mockResolvedValue(gift)},promotionRedemption:{findFirst:vi.fn().mockResolvedValue(receipt)}};
    const redemption = {orderId:"order",checkoutId:"checkout",itemId:"item"};
    expect((await quoteOfferPromotion(db as never,{...input,redemption}))?.gift?.quantity).toBe("200");
    expect(db.promotionRedemption.findFirst).toHaveBeenCalledWith({where:{promotionId:"promotion",supplierOrderId:"order",checkoutId:"checkout",buyerOrganizationId:"buyer",idempotencyKey:"checkout:checkout:item"}});
    receipt.metadata.released=true;
    expect(await quoteOfferPromotion(db as never,{...input,redemption})).toBeNull();
    expect(await quoteOfferPromotion(db as never,input)).toBeNull();
  });
  it("lets an exact100 gift proceed to the normal availability check", async () => {
    const db = {promotion:{findMany:vi.fn().mockResolvedValue([promotion])},supplierOffer:{findFirst:vi.fn().mockResolvedValue(null)}};
    await expect(quoteOfferPromotion(db as never,{...input,quantity:50})).rejects.toThrow("Подарок акции недоступен");
    expect(db.supplierOffer.findFirst).toHaveBeenCalledTimes(1);
  });
  it("rejects acceptance of an oversized historical proposal before changing reservations", async () => {
    await expect(applyAcceptedProposal({} as never,{} as never,{proposal:{lines:[{quantity:"101"}]}} as never,{} as never,"proposal",new Date(),vi.fn())).rejects.toThrow("Поставщику нужно обновить предложение");
  });
});
