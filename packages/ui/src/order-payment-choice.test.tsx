import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isValidElement, type ReactNode } from "react";
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0, jobs: [] as (() => void)[] }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useId: () => "payment-method",
  useCallback: (fn: unknown) => fn,
  useState: (initial: unknown) => { const index = hooks.cursor++; if (!(index in hooks.slots)) hooks.slots[index] = initial;
    return [hooks.slots[index], (value: unknown) => { hooks.slots[index] = typeof value === "function" ? value(hooks.slots[index]) : value; }]; },
  useRef: (initial: unknown) => { const index = hooks.cursor++; if (!(index in hooks.slots)) hooks.slots[index] = { current: initial }; return hooks.slots[index]; },
  useEffect: (fn: () => void) => { const index = hooks.cursor++; if (!(index in hooks.slots)) { hooks.slots[index] = true; hooks.jobs.push(fn); } },
}));
vi.mock("./controls", () => ({ DmButton: "button", DmField: "field" }));
vi.mock("./dm-dropdown", () => ({ DmDropdown: "dropdown" }));
vi.mock("./actions", () => ({ DmAction: "choice" }));
vi.mock("./primitives", () => ({ DmFeedback: "feedback" }));
vi.mock("./loading-state", () => ({ LoadingState: "loading" }));
import { OrderPaymentChoice } from "./order-payment-choice";
import type { OrderPaymentOptions } from "@marketplace/schemas";

const api = { orderPaymentOptions: vi.fn(), startOrderCardPayment: vi.fn() }, onStarted = vi.fn();
const options: OrderPaymentOptions = { orderId: "order", version: 3, selectable: true, reason: null, cardPayment: null,
  methods: ["CORPORATE_CARD", "BANK_TRANSFER", "PERSONAL_CARD"].map(method => ({ method: method as OrderPaymentOptions["methods"][number]["method"], available: true, reason: null })) };
function view(locale: "ru" | "kk" = "ru") {
  hooks.cursor = 0; const result = OrderPaymentChoice({ api, orderId: "order", version: 3, locale, onStarted, children: <div>transfer form</div> });
  hooks.jobs.splice(0).forEach(job => job()); return result;
}
function find(node: ReactNode, type: string): Record<string, unknown> | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, type)).find(Boolean);
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
  if (node.type === type) return node.props;
  return find(node.props.children, type);
}
const choose = (method: string) => (find(view(), "dropdown")!.onChange as (event: null, data: { value: string }) => void)(null, { value: method });
beforeEach(() => {
  hooks.slots = []; hooks.cursor = 0; hooks.jobs = []; vi.clearAllMocks();
  api.orderPaymentOptions.mockResolvedValue(options); onStarted.mockResolvedValue(undefined);
  api.startOrderCardPayment.mockResolvedValue({ paymentIntentId: "intent", method: "PERSONAL_CARD", status: "PENDING", checkoutUrl: "https://bank.example.invalid/session" });
  vi.stubGlobal("window", { location: { assign: vi.fn() } });
});
afterEach(() => vi.unstubAllGlobals());
async function ready() { expect(find(view(), "loading")).toBeDefined(); await vi.waitFor(() => expect(find(view(), "dropdown")).toBeDefined()); }
it("loads choices without initiating payment and shows bank transfer only after selection", async () => {
  await ready(); expect(find(view(), "div")).toBeUndefined();
  choose("BANK_TRANSFER"); expect(find(view(), "div")?.children).toBe("transfer form");
  expect(api.startOrderCardPayment).not.toHaveBeenCalled(); expect(window.location.assign).not.toHaveBeenCalled();
});
it("passes individual acquiring only to the payment request and redirects to the provider", async () => {
  await ready(); choose("PERSONAL_CARD");
  await (find(view(), "button")!.onClick as () => Promise<void>)();
  await vi.waitFor(() => expect(window.location.assign).toHaveBeenCalledWith("https://bank.example.invalid/session"));
  expect(api.startOrderCardPayment).toHaveBeenCalledWith("order", { expectedVersion: 3, method: "PERSONAL_CARD", idempotencyKey: expect.any(String) });
  expect(onStarted).toHaveBeenCalledTimes(1);
});
it("retains the payment key and blocks changing method after an unknown result", async () => {
  api.startOrderCardPayment.mockRejectedValueOnce(Error("timeout"));
  await ready(); choose("CORPORATE_CARD"); (find(view(), "button")!.onClick as () => void)();
  await vi.waitFor(() => expect(find(view(), "feedback")).toBeDefined());
  expect(find(view(), "dropdown")?.disabled).toBe(true);
  (find(view(), "button")!.onClick as () => void)();
  await vi.waitFor(() => expect(api.startOrderCardPayment).toHaveBeenCalledTimes(2));
  expect(api.startOrderCardPayment.mock.calls[1]).toEqual(api.startOrderCardPayment.mock.calls[0]);
});
it("clears the retained payment key only when the server reports a confirmed decline", async () => {
  api.startOrderCardPayment.mockRejectedValueOnce(Error("timeout"));
  await ready();
  choose("CORPORATE_CARD");
  await (find(view(), "button")!.onClick as () => Promise<void>)();
  const feedback = find(view(), "feedback")!;
  expect(find(view(), "dropdown")?.disabled).toBe(true);
  api.orderPaymentOptions.mockResolvedValue({ ...options, version: 5, declinedCardPaymentId: "declined-intent" });
  (find(feedback.action as ReactNode, "button")!.onClick as () => void)();
  await vi.waitFor(() => expect(find(view(), "dropdown")?.disabled).toBe(false));
  expect(find(view(), "p")?.children).toBe("Банк отклонил оплату. Выберите способ оплаты.");
  choose("PERSONAL_CARD");
  await (find(view(), "button")!.onClick as () => Promise<void>)();
  const [first, second] = api.startOrderCardPayment.mock.calls.map(call => call[1]);
  expect(second).toMatchObject({ method: "PERSONAL_CARD", expectedVersion: 5 });
  expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
});
it("shows unavailable acquiring without an enabled payment action", async () => {
  api.orderPaymentOptions.mockResolvedValue({ ...options, methods: options.methods.map(m => ({ ...m, available: m.method === "BANK_TRANSFER", reason: "Provider unavailable" })) });
  await ready(); choose("PERSONAL_CARD"); expect(find(view(), "button")?.disabled).toBe(true);
  expect(find(view("kk"), "dropdown")?.["aria-label"]).toBe("Төлем тәсілі");
});
it("exposes retry after read failure and restores the form", async () => {
  api.orderPaymentOptions.mockRejectedValueOnce(Error("offline")); view();
  await vi.waitFor(() => expect(find(view(), "feedback")).toBeDefined());
  const action = find(view(), "feedback")!.action;
  (find(action as ReactNode, "button")!.onClick as () => void)();
  await vi.waitFor(() => expect(find(view(), "dropdown")).toBeDefined());
});
it("shows all three labelled choices and preserves the exact card command in compact presentation", async () => {
  await ready();
  hooks.cursor=0;
  const compact=OrderPaymentChoice({api,orderId:'order',version:3,onStarted,presentation:'choices'});
  expect(find(compact,'dropdown')).toBeUndefined();
  const first=find(compact,'choice')!;
  expect(first.children).toBe('Юрлицо · Оплата картой');
  (first.onClick as ()=>void)();
  hooks.cursor=0;
  const selected=OrderPaymentChoice({api,orderId:'order',version:3,onStarted,presentation:'choices'});
  expect(find(selected,'choice')?.['aria-pressed']).toBe(true);
  await (find(selected,'button')!.onClick as ()=>Promise<void>)();
  expect(api.startOrderCardPayment).toHaveBeenCalledWith('order',expect.objectContaining({method:'CORPORATE_CARD',expectedVersion:3}));
});
