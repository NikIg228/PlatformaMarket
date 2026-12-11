import type { CommissionSettlement } from "@marketplace/schemas";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { renderCommissionSettlementXlsx } from "./commission-settlement-xlsx";

const invoice = {
  invoiceNumber: "COM-2026-11-test-R1", month: "2026-11", timezone: "Asia/Qyzylorda", revision: 1, currency: "KZT",
  invoiceMinor: "1200000", commissionMinor: "1200000", confirmedMinor: "300000",
} as const;

const receivedAt = "2026-12-11T10:00:00.000Z";
const settlement: CommissionSettlement = {
  packageId: "package", confirmedPayments: [{ id: "receipt", receivedAt, amountMinor: "300000" }], lateReturns: [],
  accruedAfterReturnsMinor: "1200000", debtMinor: "0", returnCreditMinor: "0",
  appliedCreditMinor: "1000000", usedReturnCreditMinor: "0", unallocatedPaymentMinor: "100000",
};

async function readWorkbook(details = settlement, header: Parameters<typeof renderCommissionSettlementXlsx>[0] = invoice) {
  const bytes = await renderCommissionSettlementXlsx(header, details);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  return workbook;
}

describe("commission settlement workbook", () => {
  it("exports the selected invoice, exact totals and one real receipt", async () => {
    const workbook = await readWorkbook();
    const sheet = workbook.getWorksheet("Сверка")!;
    const totals = new Map();
    sheet.eachRow(row => totals.set(row.getCell(1).value, row.getCell(2).value));
    expect(totals.get("Счёт")).toBe(invoice.invoiceNumber);
    expect(totals.get("Расчётный месяц")).toBe("2026-11");
    expect(totals.get("Часовой пояс периода")).toBe("Asia/Qyzylorda");
    expect(totals.get("Сумма счёта")).toBe(12000);
    expect(totals.get("Подтверждено по банку")).toBe(3000);
    expect(totals.get("Зачтено из кредитового остатка")).toBe(10000);
    expect(totals.get("Осталось оплатить")).toBe(0);
    expect(totals.get("Нераспределённое поступление")).toBe(1000);
    const receipts = workbook.getWorksheet("Поступления")!;
    expect(receipts.rowCount).toBe(2);
    expect([1, 2, 3].map(column => receipts.getCell(2, column).value)).toEqual(["receipt", receivedAt, 3000]);
    expect(workbook.getWorksheet("Поздние возвраты")!.rowCount).toBe(1);
  });

  it("preserves unknown and oversized minor units and exports untrusted text as plain strings", async () => {
    const orderNumber = "=1+1";
    const workbook = await readWorkbook({
      ...settlement, debtMinor: null, accruedAfterReturnsMinor: null, returnCreditMinor: null,
      lateReturns: [{ id: "return", orderNumber, occurredAt: receivedAt, amountMinor: "103" }],
    }, { ...invoice, invoiceMinor: "99999999999999999999" });
    const totals = new Map();
    workbook.getWorksheet("Сверка")!.eachRow(row => totals.set(row.getCell(1).value, row.getCell(2).value));
    expect(totals.get("Сумма счёта")).toBe("999999999999999999.99");
    expect(totals.get("Осталось оплатить")).toBe("Требуется сверка");
    expect(totals.get("Кредитовый остаток")).toBe("Требуется сверка");
    const returned = workbook.getWorksheet("Поздние возвраты")!.getRow(2);
    expect([1, 2, 3, 4].map(column => returned.getCell(column).value)).toEqual(["return", orderNumber, receivedAt, -1.03]);
    expect(returned.getCell(2).type).toBe(ExcelJS.ValueType.String);
  });
});
