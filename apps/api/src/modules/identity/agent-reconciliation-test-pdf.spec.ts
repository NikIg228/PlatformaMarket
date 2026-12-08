import { PDFDocument } from "pdf-lib";
import { expect, it } from "vitest";
import { renderAgentReconciliationTestPdf } from "./agent-reconciliation-test-pdf";

it("renders the same test PDF for a saved draft across requests and includes both rows", async () => {
  const savedAt = new Date("2026-11-01T10:00:00Z");
  const rows = [
    { id: "02edaa2e-6593-43e1-8771-172bd6a17001", occurredAt: "2026-10-12T10:00:00Z", kind: "RECEIPT" as const,
      supplierName: "Учебный поставщик", orderNumber: "TEST-8", quantity: "8", goodsAmountMinor: "8000000", currency: "KZT", receiptMonths: [] },
    { id: "02edaa2e-6593-43e1-8771-172bd6a17002", occurredAt: "2026-10-13T10:00:00Z", kind: "RECEIPT" as const,
      supplierName: "Учебный поставщик", orderNumber: "TEST-2", quantity: "2", goodsAmountMinor: "2000000", currency: "KZT", receiptMonths: [] },
  ];
  const reference = "a".repeat(64);
  const original = await renderAgentReconciliationTestPdf("2026-10", savedAt, rows, reference);
  const retry = await renderAgentReconciliationTestPdf("2026-10", savedAt, rows, reference);
  expect(retry.equals(original)).toBe(true);
  expect((await PDFDocument.load(original)).getTitle()).toBe("Тестовый черновик месячной сверки");
  expect((await renderAgentReconciliationTestPdf("2026-10", savedAt, rows.slice(0, 1), reference)).equals(original)).toBe(false);
  expect((await renderAgentReconciliationTestPdf("2026-10", savedAt, rows.slice(1), reference)).equals(original)).toBe(false);
  expect((await renderAgentReconciliationTestPdf("2026-10", savedAt, rows, "b".repeat(64))).equals(original)).toBe(false);
});
