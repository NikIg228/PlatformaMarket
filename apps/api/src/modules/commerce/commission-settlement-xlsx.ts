import type { CommissionPackageView, CommissionSettlement } from "@marketplace/schemas";
import ExcelJS from "exceljs";

export const commissionSettlementXlsxMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function moneyCell(minor: string | null): string | number {
  if (minor === null) return "Требуется сверка";
  const amount = BigInt(minor);
  const absolute = amount < 0n ? -amount : amount;
  // Excel numeric cells preserve up to 15 significant digits.
  if (absolute <= 999_999_999_999_999n) return Number(amount) / 100;
  return `${amount < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

type ExportInvoice = Pick<CommissionPackageView,
  "invoiceNumber" | "month" | "timezone" | "revision" | "currency" | "invoiceMinor" | "commissionMinor" | "confirmedMinor">;

export async function renderCommissionSettlementXlsx(invoice: ExportInvoice, settlement: CommissionSettlement) {
  const workbook = new ExcelJS.Workbook();
  const summary = workbook.addWorksheet("Сверка");
  summary.getColumn(1).width = 44;
  summary.getColumn(2).width = 65;
  summary.addRows([
    ["Показатель", "Значение"],
    ["Версия формата", 1],
    ["Счёт", invoice.invoiceNumber],
    ["Расчётный месяц", invoice.month],
    ["Часовой пояс периода", invoice.timezone],
    ["Версия комплекта", invoice.revision],
    ["Валюта", invoice.currency],
    ["Состояние сверки", settlement.debtMinor === null ? "Требуется сверка" : "Расчёт доступен"],
  ]);
  const totals: [string, string | null][] = [
    ["Сумма счёта", invoice.invoiceMinor],
    ["Начислено за месяц", invoice.commissionMinor],
    ["Комиссия с учётом поздних возвратов", settlement.accruedAfterReturnsMinor],
    ["Подтверждено по банку", invoice.confirmedMinor],
    ["Зачтено из кредитового остатка", settlement.appliedCreditMinor],
    ["Использовано из кредитового остатка", settlement.usedReturnCreditMinor],
    ["Осталось оплатить", settlement.debtMinor],
    ["Кредитовый остаток", settlement.returnCreditMinor],
    ["Нераспределённое поступление", settlement.unallocatedPaymentMinor],
  ];
  for (const [label, value] of totals) summary.addRow([label, moneyCell(value)]).getCell(2).numFmt = "#,##0.00";

  const receipts = workbook.addWorksheet("Поступления");
  receipts.addRow(["Идентификатор поступления", "Дата и время (UTC)", "Сумма (KZT)"]);
  receipts.columns = [{ width: 40 }, { width: 29 }, { width: 26, style: { numFmt: "#,##0.00" } }];
  for (const entry of settlement.confirmedPayments) receipts.addRow([entry.id, entry.receivedAt, moneyCell(entry.amountMinor)]);

  const returns = workbook.addWorksheet("Поздние возвраты");
  returns.addRow(["Идентификатор возврата", "Заказ", "Дата и время (UTC)", "Корректировка (KZT)"]);
  returns.columns = [{ width: 40 }, { width: 27 }, { width: 29 }, { width: 26, style: { numFmt: "#,##0.00" } }];
  for (const entry of settlement.lateReturns) returns.addRow([entry.id, entry.orderNumber, entry.occurredAt, moneyCell(`-${entry.amountMinor}`)]);
  for (const sheet of workbook.worksheets) {
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: "frozen", ySplit: 1, activeCell: "A2" }];
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
