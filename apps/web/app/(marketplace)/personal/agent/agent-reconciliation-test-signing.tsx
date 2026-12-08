"use client";

import { MarketplaceApiError, type MarketplaceApiClient } from "@marketplace/api-client";
import { NcalayerClient, NcalayerError } from "@marketplace/eds-client";
import { agentReconciliationSigningPreparationSchema, agentReconciliationTestReceiptSchema, type AgentReconciliationTestReceipt, type VerifyAgentReconciliationSignature } from "@marketplace/schemas";
import { DmButton, errorMessage } from "@marketplace/ui";
import { useRef, useState } from "react";

export function AgentReconciliationTestSigning({ api, accountId, month, disabled, csrfToken, serverAvailable, receipt, onReceipt }: {
  api: MarketplaceApiClient; accountId: string; month: string; disabled: boolean;
  csrfToken: () => string | null; serverAvailable: boolean; receipt?: AgentReconciliationTestReceipt;
  onReceipt: (receipt: AgentReconciliationTestReceipt) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const pending = useRef<VerifyAgentReconciliationSignature | null>(null);
  const inFlight = useRef(false);

  async function trySigning(persist: boolean) {
    if (inFlight.current || disabled) return;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const client = new NcalayerClient({ locale: "ru", timeoutMs: 120_000 });
      if (!persist) {
        const { blob } = await api.agentReconciliationTestPdf(month, accountId);
        await client.signCmsDetached(new Uint8Array(await blob.arrayBuffer()));
        setMessage("Пробная подпись получена в NCALayer");
        return;
      }
      const csrf = csrfToken();
      if (!csrf) throw new Error("Войдите в личный аккаунт повторно");
      if (!pending.current) {
        const { pdfBase64, ...preparation } = agentReconciliationSigningPreparationSchema.parse(await api.prepareAgentReconciliationTestSignature(month, accountId, csrf));
        const bytes = Uint8Array.from(atob(pdfBase64), character => character.charCodeAt(0));
        const signed = await client.signCmsDetached(bytes);
        if (signed.dataChecksumSha256 !== preparation.originalSha256) throw new Error("Контрольная сумма тестового PDF изменилась");
        pending.current = { ...preparation, expectedAccountId: accountId, cmsBase64: signed.signedContainerBase64 };
      }
      const result = await api.verifyAgentReconciliationTestSignature(month, pending.current, csrf);
      onReceipt(agentReconciliationTestReceiptSchema.parse(result));
      pending.current = null;
    } catch (cause) {
      if (cause instanceof MarketplaceApiError && cause.status >= 400 && cause.status < 500 && ![408, 429].includes(cause.status)) pending.current = null;
      setError(cause instanceof NcalayerError
        ? cause.code === "USER_CANCELLED" ? "Подписание отменено" : "Проверьте, что NCALayer запущен, и повторите проверку"
        : errorMessage(cause));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <section aria-labelledby="reconciliation-test-signing-title" aria-busy={busy}>
    <h4 id="reconciliation-test-signing-title">Тестовая подпись сверки</h4>
    <p role="status">{receipt ? "Пробная подпись проверена и сохранена" : "Ожидает подписи"}</p>
    {!receipt ? <DmButton type="button" disabled={busy || disabled} onClick={() => void trySigning(false)}>
      Проверить подписание в NCALayer
    </DmButton> : null}
    {serverAvailable && !receipt ? <DmButton type="button" disabled={busy || disabled} onClick={() => void trySigning(true)}>
      {pending.current ? "Повторить проверку подписи" : "Подписать и сохранить результат проверки"}
    </DmButton> : null}
    {busy ? <p role="status">Проверяем подпись…</p> : null}
    {message ? <p role="status">{message}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}
