import type { PersonalCartAdd, PersonalCartReprice, PersonalCartUpdate, PersonalCartVersion } from "@marketplace/schemas";
import type { ClientTransport } from "../transport-contract";

export function personalCartApi(transport: ClientTransport) {
  const base = "/auth/personal-cart";
  const path = (cartId: string) => `${base}/${encodeURIComponent(cartId)}`;
  const read = (suffix: string, signal?: AbortSignal) => transport.request(suffix, { credentials: "include", signal });
  const write = async (suffix: string, method: string, input: object, csrfToken: string) => {
    const { personalCartSchema } = await import("@marketplace/schemas/personal-cart");
    return personalCartSchema.parse(await transport.request(suffix, {
      method, credentials: "include", headers: { "x-csrf-token": csrfToken }, body: JSON.stringify(input),
    }));
  };

  return {
    async account(signal?: AbortSignal) {
      const [{ personalCartAccountSchema }, result] = await Promise.all([import("@marketplace/schemas/personal-cart"), read(`${base}/account`, signal)]);
      return personalCartAccountSchema.parse(result);
    },
    async current(signal?: AbortSignal) {
      const [{ personalCartSchema }, result] = await Promise.all([import("@marketplace/schemas/personal-cart"), read(`${base}/current`, signal)]);
      return personalCartSchema.nullable().parse(result);
    },
    create: (expectedAccountId: string, csrfToken: string) => write(base, "POST", { expectedAccountId }, csrfToken),
    add: (cartId: string, input: PersonalCartAdd, csrfToken: string) => write(`${path(cartId)}/items`, "POST", input, csrfToken),
    update: (cartId: string, itemId: string, input: PersonalCartUpdate, csrfToken: string) => write(`${path(cartId)}/items/${encodeURIComponent(itemId)}`, "PATCH", input, csrfToken),
    remove: (cartId: string, itemId: string, input: PersonalCartVersion, csrfToken: string) => write(`${path(cartId)}/items/${encodeURIComponent(itemId)}`, "DELETE", input, csrfToken),
    async validate(cartId: string, signal?: AbortSignal) {
      const [{ personalCartValidationSchema }, result] = await Promise.all([
        import("@marketplace/schemas/personal-cart"),
        transport.request(`${path(cartId)}/validate`, { method: "POST", credentials: "include", signal }),
      ]);
      return personalCartValidationSchema.parse(result);
    },
    reprice: (cartId: string, input: PersonalCartReprice, csrfToken: string) => write(`${path(cartId)}/reprice`, "POST", input, csrfToken),
  };
}
