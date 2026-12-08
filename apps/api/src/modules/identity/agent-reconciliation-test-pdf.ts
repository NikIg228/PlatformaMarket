import { Prisma } from "@prisma/client";
import type { AgentReconciliation } from "@marketplace/schemas";
import { renderDocumentPdf } from "../documents/document-renderer.service";

const kinds = { RECEIPT: "Приёмка", RETURN: "Возврат", RETURN_REVIEW: "Возврат на сверке", RECEIPT_CORRECTION: "Исправление приёмки" };

export function renderAgentReconciliationTestPdf(month: string, savedAt: Date, rows: AgentReconciliation["rows"], reference: string) {
  const details = rows.map((row, index) =>
    `${index + 1}. ${kinds[row.kind]} · ${row.occurredAt.slice(0, 10)} · ${row.supplierName}\n` +
    `Заказ: ${row.orderNumber} · Количество: ${row.quantity ?? "нет данных"}\n` +
    `Стоимость товара: ${new Prisma.Decimal(row.goodsAmountMinor).div(100).toFixed(2)} ${row.currency}` +
    (row.receiptMonths.length ? `\nИсходные месяцы приёмки: ${row.receiptMonths.join(", ")}` : "") +
    (row.correctedReceipt ? `\nОшибочная приёмка: ${row.correctedReceipt.occurredAt.slice(0, 10)}` : ""));
  const text = [`Период: ${month} (UTC)`, `Черновик сохранён: ${savedAt.toISOString()}`,
    "Тестовая проверка подписи. Ставка не утверждена.", `Идентификатор: ${reference}`, "", ...details.flatMap(row => [row, ""]),
  ].join("\n");
  return renderDocumentPdf("Тестовый черновик месячной сверки", text, savedAt);
}
