import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PermissionsProvider } from "@marketplace/ui/permissions";
import { PermissionBoundary } from "./permission-boundary";
import { ProductActions } from "./product-actions";
import { OrderResponseDeadline } from "./order-response-deadline";

vi.mock("./workspace", () => ({ useWorkspace: () => ({ locale: "ru" }) }));
vi.mock("@marketplace/api-client", () => ({ frontendFeatures: { promotions: true } }));
vi.mock("@fluentui/react-components", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(import.meta.url)("@fluentui/react-components");
});

describe("cabinet actions follow current state and permissions", () => {
  it("does not mount a denied feature and does not claim a saved draft", () => {
    const Feature = vi.fn(() => <p>Review form</p>);
    const html = renderToStaticMarkup(<PermissionsProvider permissions={[]}><PermissionBoundary required={["trust.review.create"]}><Feature /></PermissionBoundary></PermissionsProvider>);
    expect(Feature).not.toHaveBeenCalled();
    expect(html).toContain("недоступен вашей роли");
    expect(html).not.toContain("Ввод сохранён");
  });
  it("offers promotions only with the same permissions as the destination", () => {
    const render = (permissions: string[]) => renderToStaticMarkup(<PermissionsProvider permissions={permissions}><ProductActions /></PermissionsProvider>);
    expect(render(["promotion.view"])).not.toContain('href="/supplier/products/promotions"');
    expect(render(["promotion.view", "promotion.manage"])).toContain('href="/supplier/products/promotions"');
    expect(render([])).toContain('href="/supplier/products/import"');
  });
  it("keeps an active response visible but collapses completed history", () => {
    const order = { status: "AWAITING_CONFIRMATION", responseDeadlineAt: "2026-11-18T10:00:00Z" };
    const active = renderToStaticMarkup(<OrderResponseDeadline order={order} role="clinic" locale="ru" />);
    const completed = renderToStaticMarkup(<OrderResponseDeadline order={{ ...order, status: "CONFIRMED", responseReceivedAt: "2026-11-18T09:30:00Z" }} role="clinic" locale="ru" />);
    expect(active).not.toContain("<details");
    expect(completed).toContain("<details");
    expect(completed).not.toContain("<details open");
    expect(completed).toContain("Ответ поставщика получен");
  });
});
