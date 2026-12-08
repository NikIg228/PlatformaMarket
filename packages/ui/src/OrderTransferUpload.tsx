import { DmFileInput } from "./controls";

import type { OrderWorkflowResponse } from "@marketplace/schemas";

import { DmButton } from "./actions";
import { DmField, DmInput } from "./controls";
import { Section } from "./primitives";

import { type WorkflowAction as Action } from "./order-workflow-command";
import { moneyInputValue, parseMoneyInput } from "./money";

import type { Dispatch, SetStateAction, RefObject } from "react";

type Props = {
  mayInvoice: boolean;
  fileInputId: string;
  fileInputRef: RefObject<HTMLInputElement | null>;
  busy: boolean;
  setFile: Dispatch<SetStateAction<File | null>>;
  uploaded: RefObject<{
    file: File;
    id: string;
    amountMinor: string;
    currency: string;
  } | null>;
  uploadNumber: RefObject<string>;
  mayReport: boolean;
  data: OrderWorkflowResponse;
  transferAmount: string | null;
  setTransferAmount: Dispatch<SetStateAction<string | null>>;
  paidAt: string;
  setPaidAt: Dispatch<SetStateAction<string>>;
  comment: string;
  setComment: Dispatch<SetStateAction<string>>;
  file: File | null;
  has: (...required: string[]) => boolean;
  canAct: (action: Action["action"]) => boolean;
  submit: () => Promise<void>;
};

export function OrderTransferUpload({
  mayInvoice,
  fileInputId,
  fileInputRef,
  busy,
  setFile,
  uploaded,
  uploadNumber,
  mayReport,
  data,
  transferAmount,
  setTransferAmount,
  paidAt,
  setPaidAt,
  comment,
  setComment,
  file,
  has,
  canAct,
  submit,
}: Props) {
  const canUpload = has("document.upload");
  return (
    <Section
      title={mayInvoice ? "Загрузить готовый счёт" : "Сообщить о переводе"}
    >
      {mayInvoice || canUpload ? <DmField
        label={{
          htmlFor: fileInputId,
          children: mayInvoice
            ? "Счёт, PDF до 10 МБ"
            : "Квитанция, PDF до 10 МБ",
        }}
        hint={mayReport ? "Квитанция необязательна." : undefined}
      >
        <DmFileInput
          id={fileInputId}
          ref={fileInputRef}
          accept="application/pdf,.pdf"
          disabled={busy || !canUpload}
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            uploaded.current = null;
            uploadNumber.current = "";
          }}
        />
      </DmField> : null}
      {mayReport ? (
        <>
          <DmField
            label={`Сумма этого перевода, ${data.order.currency}`}
            validationState={
              transferAmount !== null && !parseMoneyInput(transferAmount)
                ? "error"
                : "none"
            }
            validationMessage={
              transferAmount !== null && !parseMoneyInput(transferAmount)
                ? "Укажите положительную сумму с точностью до двух знаков"
                : undefined
            }
          >
            <DmInput
              inputMode="decimal"
              disabled={busy}
              value={
                transferAmount ??
                moneyInputValue(
                  data.paymentSummary?.remainingAmountMinor ??
                    data.order.subtotalAmountMinor,
                )
              }
              onChange={(_, d) => setTransferAmount(d.value)}
            />
          </DmField>
          <DmField label="Дата и время перевода">
            <DmInput
              type="datetime-local"
              value={paidAt}
              disabled={busy}
              onChange={(_, d) => setPaidAt(d.value)}
            />
          </DmField>
          <DmField label="Комментарий к переводу">
            <DmInput value={comment} disabled={busy} onChange={(_, d) => setComment(d.value)} />
          </DmField>
        </>
      ) : null}
      <DmButton
        appearance="primary"
        disabled={
          busy ||
          (mayInvoice && !file) ||
          (Boolean(file) && !canUpload) ||
          !canAct(mayInvoice ? "ISSUE_INVOICE" : "REPORT_TRANSFER")
        }
        onClick={() => void submit()}
      >
        {busy
          ? "Сохраняем…"
          : mayInvoice
            ? "Выставить счёт"
            : "Сообщить о переводе"}
      </DmButton>
    </Section>
  );
}
