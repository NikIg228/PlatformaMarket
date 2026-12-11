import { personalCartAccountSchema, personalCartSchema, personalCartValidationSchema,
  type PersonalCartAdd, type PersonalCartReprice, type PersonalCartUpdate, type PersonalCartVersion } from "@marketplace/schemas";
import type { ClientTransport } from "../transport-contract";

export function personalCartApi(transport: ClientTransport) {
  const base = "/auth/personal-cart";
  const path = (cartId: string) => `${base}/${encodeURIComponent(cartId)}`;
  const read = (suffix: string, signal?: AbortSignal) => transport.request(suffix, { credentials: "include", signal });
  const write = async (suffix: string, method: string, input: object, csrfToken: string) => personalCartSchema.parse(await transport.request(suffix, {
    method, credentials: "include", headers: { "x-csrf-token": csrfToken }, body: JSON.stringify(input),
  }));

  return {
    async account(signal?: AbortSignal) { return personalCartAccountSchema.parse(await read(`${base}/account`, signal)); },
    async current(signal?: AbortSignal) { return personalCartSchema.nullable().parse(await read(`${base}/current`, signal)); },
    create: (expectedAccountId: string, csrfToken: string) => write(base, "POST", { expectedAccountId }, csrfToken),
    add: (cartId: string, input: PersonalCartAdd, csrfToken: string) => write(`${path(cartId)}/items`, "POST", input, csrfToken),
    update: (cartId: string, itemId: string, input: PersonalCartUpdate, csrfToken: string) => write(`${path(cartId)}/items/${encodeURIComponent(itemId)}`, "PATCH", input, csrfToken),
    remove: (cartId: string, itemId: string, input: PersonalCartVersion, csrfToken: string) => write(`${path(cartId)}/items/${encodeURIComponent(itemId)}`, "DELETE", input, csrfToken),
    async validate(cartId: string, signal?: AbortSignal) {
      return personalCartValidationSchema.parse(await transport.request(`${path(cartId)}/validate`, { method: "POST", credentials: "include", signal }));
    },
    reprice: (cartId: string, input: PersonalCartReprice, csrfToken: string) => write(`${path(cartId)}/reprice`, "POST", input, csrfToken),
  };
}
