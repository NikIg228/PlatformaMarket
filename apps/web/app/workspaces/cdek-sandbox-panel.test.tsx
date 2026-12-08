import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type { MarketplaceApiClient } from "@marketplace/api-client";
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0, effects: [] as (() => void)[] }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useState: (initial: unknown) => { const index = hooks.cursor++; if (!(index in hooks.slots)) hooks.slots[index] = initial; return [hooks.slots[index], (value: unknown) => { hooks.slots[index] = typeof value === "function" ? value(hooks.slots[index]) : value; }]; },
  useRef: (initial: unknown) => { const index = hooks.cursor++; if (!(index in hooks.slots)) hooks.slots[index] = { current: initial }; return hooks.slots[index]; },
  useEffect: (effect: () => void, deps: unknown[]) => { const index = hooks.cursor++; const previous = hooks.slots[index] as unknown[] | undefined; if (!previous || deps.some((value,i) => !Object.is(value,previous[i]))) { hooks.slots[index] = deps; hooks.effects.push(effect); } },
}));
vi.mock("@marketplace/ui", () => ({ DmButton: "button", DmField: "field", DmInput: "input", DmSelect: "select", Section: "section" }));
vi.mock("@marketplace/ui/primitives", () => ({ ErrorState: "error" }));
vi.mock("@marketplace/ui/loading-state", () => ({ LoadingState: "loading" }));
vi.mock("@marketplace/ui/money", () => ({ formatMoney: (value: string) => value }));
import { CdekSandboxPanel } from "./cdek-sandbox-panel";
import { emptyCdekDraft, writeCdekDraft } from "./cdek-sandbox-draft";
type Node = ReactElement<Record<string, unknown>>;
function nodes(value: ReactNode): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!isValidElement<Record<string, unknown>>(value)) return [];
  return [value, ...nodes(value.props.children as ReactNode)];
}
describe("CDEK order panel", () => {
  const status = vi.fn(), quote = vi.fn();
  const cache = new Map<string,string>();
  let storageKey: string | undefined;
  const api = { cdekSandboxStatus: status, cdekSandboxQuote: quote } as unknown as MarketplaceApiClient;
  const render = () => { hooks.cursor = 0; const tree = CdekSandboxPanel({ api, orderId: "order", locale: "ru", storageKey }); for (const effect of hooks.effects.splice(0)) effect(); return nodes(tree); };
  const action = (tree: Node[]) => tree.find(node => node.type === "button" && node.props.children === "Рассчитать доставку")!.props.onClick as () => void;
  async function ready() { render(); await Promise.resolve(); await Promise.resolve(); return render(); }
  function fill() {
    let tree = render();
    for (const node of tree.filter(node => typeof node.props.onChange === "function" && typeof node.type === "function")) (node.props.onChange as (city: unknown) => void)({ query: "Алматы", city: { code: 4756, city: "Алматы", region: "" } });
    tree = render();
    for (const node of tree.filter(node => node.type === "input")) (node.props.onChange as (event: null, data: { value: string }) => void)(null, { value: String(node.props["aria-label"]).startsWith("Вес") ? "1000" : "20" });
  }
  beforeEach(() => { hooks.slots = []; hooks.effects = []; hooks.cursor = 0; cache.clear(); storageKey=undefined; vi.stubGlobal("sessionStorage", {getItem:(key:string)=>cache.get(key)??null,setItem:(key:string,value:string)=>cache.set(key,value)}); status.mockReset().mockResolvedValue({ enabled: true, mode: "sandbox" }); quote.mockReset(); });
  it("rejects incomplete input before contacting CDEK", async () => {
    action(await ready())(); expect(quote).not.toHaveBeenCalled(); expect(render().some(node => node.type === "error")).toBe(true);
  });
  it("keeps parcel inputs when the provider fails and permits retry", async () => {
    await ready(); fill(); quote.mockRejectedValue(new Error("upstream secret")); action(render())(); await Promise.resolve(); await Promise.resolve();
    const tree = render(); expect(tree.find(node => node.type === "input" && node.props["aria-label"] === "Вес с упаковкой, г: 1")?.props.value).toBe("1000");
    expect(tree.find(node => node.type === "error")?.props.description).not.toContain("secret");
    expect(tree.find(node => node.type === "button" && node.props.children === "Рассчитать доставку")?.props.disabled).toBe(false);
  });
  it("removes obsolete tariffs as soon as parcel parameters change", async () => {
    await ready(); fill(); quote.mockResolvedValue({ mode: "sandbox", payable: false, currency: "KZT", tariffs: [{ code: 136, name: "Тариф", deliveryMode: 4, amountMinor: "10000", minDays: 2, maxDays: 3 }] });
    action(render())(); await Promise.resolve(); await Promise.resolve(); let tree = render(); expect(tree.some(node => node.type === "select")).toBe(true);
    (tree.find(node => node.type === "select")!.props.onChange as (event: null, data: { value: string }) => void)(null, { value: "136" });
    tree = render(); expect(tree.some(node => node.props.role === "status")).toBe(true);
    (tree.find(node => node.type === "input")!.props.onChange as (event: null, data: { value: string }) => void)(null, { value: "2000" });
    tree = render(); expect(tree.some(node => node.type === "select")).toBe(false); expect(tree.some(node => node.props.role === "status")).toBe(false);
  });
  it("shows disabled configuration without a calculation action", async () => {
    status.mockResolvedValue({ enabled: false }); const tree = await ready(); expect(tree.some(node => node.type === "button")).toBe(false);
    expect(tree.some(node => node.props.children === "Тестовое подключение не настроено на сервере.")).toBe(true);
  });
  it("validates every parcel, submits all places, and invalidates a quote when a place is removed", async () => {
    await ready(); fill();
    const click = (label: string) => (render().find(node => node.type === "button" && node.props.children === label)!.props.onClick as () => void)();
    click("Добавить грузовое место");
    action(render())(); expect(quote).not.toHaveBeenCalled();
    fill();
    quote.mockResolvedValue({ mode:"sandbox", payable:false, currency:"KZT", tariffs:[{code:136,name:"Test",deliveryMode:4,amountMinor:"10000",minDays:1,maxDays:2}] });
    action(render())(); await Promise.resolve(); await Promise.resolve();
    expect(quote.mock.calls[0]![1].packages).toHaveLength(2);
    expect(render().some(node => node.type === "select")).toBe(true);
    click("Удалить место");
    expect(render().filter(node => node.type === "input")).toHaveLength(4);
    expect(render().some(node => node.type === "select")).toBe(false);
  });
  it("never creates more than twenty parcel inputs", async () => {
    await ready();
    for (let i=0;i<22;i++) (render().find(node => node.type === "button" && node.props.children === "Добавить грузовое место")!.props.onClick as () => void)();
    expect(render().filter(node => node.type === "input")).toHaveLength(80);
    expect(render().find(node => node.type === "button" && node.props.children === "Добавить грузовое место")?.props.disabled).toBe(true);
  });
  it("restores the draft but cannot book from a stale tariff before recalculation and explicit selection", async () => {
    storageKey="scoped-draft"; const draft=emptyCdekDraft();
    draft.from={query:"Алматы",city:{code:4756,city:"Алматы",region:""}};
    draft.to={query:"Караганда",city:{code:7669,city:"Караганда",region:""}};
    draft.parcels[0]={id:"first",weight:"1000",length:"20",width:"20",height:"10"};
    draft.tariff="136";draft.points={from:"ALM1",to:"KAR1"};cache.set(storageKey,writeCdekDraft(draft));
    let tree=await ready();expect(tree.find(node=>node.type==="input")?.props.value).toBe("1000");
    expect(tree.find(node=>"selection" in node.props)?.props.selection).toBeNull();
    expect(quote).not.toHaveBeenCalled();
    quote.mockResolvedValue({mode:"sandbox",payable:false,currency:"KZT",tariffs:[{code:136,name:"Test",deliveryMode:4,amountMinor:"20000",minDays:1,maxDays:2}]});
    action(tree)();await Promise.resolve();await Promise.resolve();tree=render();
    expect(tree.find(node=>"selection" in node.props)?.props.selection).toBeNull();
    (tree.find(node=>node.type==="select")!.props.onChange as (e:null,d:{value:string})=>void)(null,{value:"136"});
    tree=render();expect(tree.find(node=>"selection" in node.props)?.props.selection).toMatchObject({expectedAmountMinor:"20000"});
    expect(tree.find(node=>"draftPoints" in node.props)?.props.draftPoints).toEqual({from:"ALM1",to:"KAR1"});
  });
  it("keeps entered data and warns when browser persistence is unavailable", async () => {
    storageKey="blocked";vi.stubGlobal("sessionStorage",{getItem:()=>{throw Error("blocked");},setItem:()=>{throw Error("blocked");}});
    await ready();fill();const tree=render();
    expect(tree.find(node=>node.type==="input")?.props.value).toBe("1000");
    expect(tree.some(node=>node.props.description==="Браузер не смог сохранить ввод. Не закрывайте и не перезагружайте страницу.")).toBe(true);
  });
});
