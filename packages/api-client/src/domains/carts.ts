import type { ClientTransport } from "../transport-contract";
import type {CreatePurchaseDraftRequest} from '@marketplace/schemas';
import { removeSavedListItemSchema, savedListItemSchema, savedListSchema, savedListsSchema, type CreateSavedListInput, type UpsertSavedListItemInput } from "@marketplace/schemas";

export function createPurchaseDraft(transport: ClientTransport, buyerOrganizationId: string, input: CreatePurchaseDraftRequest) {
  return transport.post<CartResponse>(`/buyers/${buyerOrganizationId}/purchase-drafts`, input);
}
export function getCart(transport: ClientTransport, cartId: string) {
  return transport.get<CartResponse>(`/carts/${cartId}`);
}
import type { CartResponse, CreateCartRequest, AddCartItemRequest, CartItemResponse, UpdateCartItemRequest, CartVersionRequest, RepriceCartRequest, CartValidationResponse, CheckoutCartRequest, CheckoutResponse, RecoverCartRequest } from "@marketplace/schemas";

export function listCarts(transport: ClientTransport, buyerOrganizationId: string) {
    return transport.get<CartResponse[]>(`/buyers/${buyerOrganizationId}/carts`);
  }

export function createCart(transport: ClientTransport, buyerOrganizationId: string, input: CreateCartRequest) {
    return transport.post<CartResponse>(
      `/buyers/${buyerOrganizationId}/carts`,
      input,
    );
  }

export function addCartItem(transport: ClientTransport, cartId: string, input: AddCartItemRequest) {
    return transport.post<CartItemResponse>(`/carts/${cartId}/items`, input);
  }

export function updateCartItem(transport: ClientTransport, cartId: string, itemId: string, input: UpdateCartItemRequest) {
    return transport.patch<CartResponse>(`/carts/${cartId}/items/${itemId}`, input);
  }

export function removeCartItem(transport: ClientTransport, cartId: string, itemId: string, input: CartVersionRequest) {
    return transport.request<CartResponse>(`/carts/${cartId}/items/${itemId}`, { method: "DELETE", body: JSON.stringify(input) });
  }

export function repriceCart(transport: ClientTransport, cartId: string, input: RepriceCartRequest = {}) {
    return transport.post<CartResponse>(`/carts/${cartId}/reprice`, input);
  }

export function validateCart(transport: ClientTransport, cartId: string) {
    return transport.post<CartValidationResponse>(`/carts/${cartId}/validate`);
  }

export function checkoutCart(transport: ClientTransport, cartId: string, input: CheckoutCartRequest) {
    return transport.post<CheckoutResponse>(`/carts/${cartId}/checkout`, input);
  }

export function getCheckout(transport: ClientTransport, checkoutId: string) {
    return transport.get<CheckoutResponse>(`/checkouts/${checkoutId}`);
  }

export function recoverCart(transport: ClientTransport, cartId: string, input: RecoverCartRequest) {
    return transport.post<CartResponse>(`/carts/${cartId}/recover`, input);
  }

export function postponeCartItem(transport:ClientTransport,cartId:string,itemId:string,input:CartVersionRequest){
  return transport.post<CartResponse>(`/carts/${cartId}/items/${itemId}/postpone`,input);
}

const savedListsPath = "/owner/saved-lists";

export async function listSavedPurchaseLists(transport: ClientTransport, signal?: AbortSignal) {
  return savedListsSchema.parse(await transport.request(savedListsPath, { signal }));
}

export async function createSavedPurchaseList(transport: ClientTransport, input: CreateSavedListInput) {
  return savedListSchema.parse(await transport.post(savedListsPath, input));
}

export async function savePurchaseListItem(transport: ClientTransport, listId: string, input: UpsertSavedListItemInput) {
  return savedListItemSchema.parse(await transport.post(`${savedListsPath}/${listId}/items`, input));
}

export async function removePurchaseListItem(transport: ClientTransport, listId: string, itemId: string) {
  return removeSavedListItemSchema.parse(await transport.request(`${savedListsPath}/${listId}/items/${itemId}`, { method: "DELETE" }));
}
