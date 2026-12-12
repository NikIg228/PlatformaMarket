import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { OrderReturn, OrderWorkflowResponse } from "@marketplace/schemas";
import { PermissionsProvider } from "./permissions";
import { TransferCorrections } from "./transfer-corrections";
import { OrderReturnPanel } from "./order-return-panel";

vi.mock("@fluentui/react-components", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(import.meta.url)("@fluentui/react-components");
});

const paid = {
  paymentChannel: "BANK_TRANSFER", paymentStatus: "PAID", status: "PAID", invoiceDocumentId: "invoice",
  claims: [{ id: "claim", invoiceDocumentId: "invoice", status: "CONFIRMED", receivedAmountMinor: "450000" }],
  order: { buyerOrganizationId: "buyer", supplierOrganizationId: "supplier", items: [], currency: "KZT" },
  paymentSummary: { confirmedAmountMinor: "450000" }, canRequestPartialCancellation: true,
} as unknown as OrderWorkflowResponse;

function supplier(status: OrderReturn["status"], canUpload = true) {
  const data = { ...paid, returns: [{ status } as OrderReturn] };
  const permissions = ["order.confirm", "payment.transfer.confirm"];
  if (canUpload) permissions.push("document.upload");
  return renderToStaticMarkup(<PermissionsProvider permissions={permissions}>
    <TransferCorrections data={data} party="supplier" correct={vi.fn()} refresh={vi.fn()} download={vi.fn()} />
  </PermissionsProvider>);
}

it.each(["REQUESTED","WITHDRAWAL_REQUESTED","AGREED","REFUND_SENT","REFUND_RECEIVED"] as const)(
  "withholds the correction form for a %s cancellation", status => {
    expect(supplier(status)).toContain("Исправление перевода недоступно");
    expect(supplier(status)).not.toContain("Сообщить об ошибке в оплате");
  });

it.each(["WITHDRAWN","REJECTED"] as const)("restores the correction only for authorized staff after %s", status => {
  expect(supplier(status)).toContain("Сообщить об ошибке в оплате");
  expect(supplier(status, false)).not.toContain("Сообщить об ошибке в оплате");
});

it("pauses the clinic return form while the transfer is under review even with a stale eligibility flag", () => {
  const render = (correctionPending: boolean) => renderToStaticMarkup(
    <OrderReturnPanel data={{...paid, correctionPending}} organizationId="buyer" busy={false} canAct={() => true}
      api={{uploadDocument:vi.fn()}} perform={vi.fn()} download={vi.fn()} />
  );
  expect(render(false)).toContain("Отправить заявку на возврат");
  const held = render(true);
  expect(held).toContain("Отмена и возврат приостановлены");
  expect(held).not.toContain("Причина обращения");
});
