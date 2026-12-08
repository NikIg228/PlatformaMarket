"use client";

import { MarketplaceApiClient, MarketplaceApiError } from "@marketplace/api-client";
import { NcalayerClient, NcalayerError } from "@marketplace/eds-client";
import { agentAgreementViewSchema, type AgentAgreementView, type SignAgentAgreement } from "@marketplace/schemas";
import { DmButton, LoadingState, errorMessage } from "@marketplace/ui";
import { useEffect, useRef, useState } from "react";
import { normalizeIdentityCms } from "../../../workspaces/identity-signing-feedback";

const root = "/api/auth/agent-program/agreement";
const date = new Intl.DateTimeFormat("ru-KZ", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Qyzylorda" });
const originalPdf = (id: string) => `${root}/originals/${id}/pdf`;

export function AgentAgreement({ api, accountId, csrfToken }: { api: MarketplaceApiClient; accountId: string; csrfToken: () => string | null }) {
  const [agreement, setAgreement] = useState<AgentAgreementView>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<SignAgentAgreement | null>(null);
  const locked = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void api.agentAgreement(controller.signal).then(value => setAgreement(agentAgreementViewSchema.parse(value))).catch(cause => {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, accountId]);

  async function action(work: (csrf: string) => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      const csrf = csrfToken();
      if (!csrf) throw new Error("Войдите в личный аккаунт повторно");
      await work(csrf);
    } catch (cause) {
      if (cause instanceof MarketplaceApiError && [401, 403, 409, 422].includes(cause.status)) {
        pending.current = null;
        void api.agentAgreement().then(value => setAgreement(agentAgreementViewSchema.parse(value))).catch(() => undefined);
      }
      setError(cause instanceof NcalayerError
        ? cause.code === "USER_CANCELLED" ? "Подписание отменено" : "Проверьте, что NCALayer запущен, и повторите подписание"
        : errorMessage(cause));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function prepare() {
    if (agreement?.status !== "AWAITING_SIGNATURE") return;
    const version = agreement.version;
    await action(async csrf => {
      pending.current = null;
      setAgreement(agentAgreementViewSchema.parse(await api.prepareAgentAgreement({ expectedAccountId: accountId, version }, csrf)));
    });
  }

  async function sign() {
    if (agreement?.status !== "AWAITING_SIGNATURE" || !agreement.preparation) return;
    const { id, checksumSha256 } = agreement.preparation;
    const version = agreement.version;
    await action(async csrf => {
      if (pending.current?.preparationId !== id) {
        const { blob } = await api.agentAgreementOriginal(id);
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const checksum = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
        if (checksum !== checksumSha256) throw new Error("Оригинал договора изменился. Подготовьте его заново.");
        const signature = await new NcalayerClient({ locale: "ru", timeoutMs: 120_000 }).signCmsDetached(bytes);
        if (signature.dataChecksumSha256 !== checksumSha256) throw new Error("Подпись относится к другому документу");
        pending.current = { expectedAccountId: accountId, version, preparationId: id, cmsBase64: normalizeIdentityCms(signature.signedContainerBase64) };
      }
      setAgreement(agentAgreementViewSchema.parse(await api.signAgentAgreement(pending.current, csrf)));
      pending.current = null;
    });
  }

  const prepared = agreement?.status === "AWAITING_SIGNATURE" ? agreement.preparation : null;
  return <section aria-labelledby="agent-agreement-title" aria-busy={busy}>
    <h2 id="agent-agreement-title">Агентский договор</h2>
    {loading ? <LoadingState label="Загружаем договор" /> : null}
    {error ? <p role="alert">{error}</p> : null}
    {agreement?.status === "UNAVAILABLE" ? <p>Действующая редакция пока не опубликована.</p> : null}
    {agreement && agreement.status !== "UNAVAILABLE" ? <>
      <p>{agreement.title} · Редакция {agreement.version} от {date.format(new Date(agreement.effectiveFrom))}</p>
      <p><a href={`${root}/editions/${agreement.version}/pdf`} target="_blank" rel="noopener">Открыть действующую редакцию (PDF)</a></p>
      <p role="status">{agreement.status === "SIGNED" ? `Подписано ${date.format(new Date(agreement.signedAt))}` : "Ожидает подписи"}</p>
      {agreement.status === "SIGNED" ? <p><a href={originalPdf(agreement.signatureId)} target="_blank" rel="noopener">Открыть подписанный оригинал (PDF)</a></p> : null}
      {agreement.status === "AWAITING_SIGNATURE" && !agreement.signingAvailable ? <p>Проверка ЭЦП временно недоступна.</p> : null}
      {agreement.status === "AWAITING_SIGNATURE" && agreement.signingAvailable && !prepared
        ? <DmButton appearance="secondary" disabled={busy} onClick={() => void prepare()}>Подготовить к подписанию</DmButton> : null}
      {agreement.status === "AWAITING_SIGNATURE" && prepared ? <>
        <p><a href={originalPdf(prepared.id)} target="_blank" rel="noopener">Открыть оригинал для подписи (PDF)</a></p>
        <DmButton appearance="primary" disabled={busy || !agreement.signingAvailable} onClick={() => void sign()}>
          {busy ? "Проверяем подпись…" : pending.current ? "Повторить отправку подписи" : "Подписать через NCALayer"}
        </DmButton>
      </> : null}
    </> : null}
  </section>;
}
