"use client";

import { MarketplaceApiClient, MarketplaceApiError } from "@marketplace/api-client";
import { agentAccountProgramSchema, agentProgramPath, type AgentAccountProgram } from "@marketplace/schemas";
import { withWorkspaceReturn } from "@marketplace/schemas/product-navigation";
import { DmButton, DmSurface, LoadingState, errorMessage } from "@marketplace/ui";
import { useEffect, useMemo, useState } from "react";
import { AgentAgreement } from "./agent-agreement";
import { AgentReconciliation } from "./agent-reconciliation";

const date = new Intl.DateTimeFormat("ru-KZ", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Qyzylorda" });
const statusLabels = { WAITING_RECEIPT: "Ожидает первого получения", WINDOW_ACTIVE: "Период активен", WINDOW_ENDED: "Период завершён" };
const signIn = withWorkspaceReturn("/login", agentProgramPath);

function signInCsrf() {
  const cookie = document.cookie.split(";").map(part => part.trim()).find(part => part.startsWith("mp_csrf="));
  return cookie ? decodeURIComponent(cookie.slice("mp_csrf=".length)) : null;
}

export function AgentCabinet() {
  const api = useMemo(() => new MarketplaceApiClient(process.env.NEXT_PUBLIC_API_URL ?? "/api", {}), []);
  const [data, setData] = useState<AgentAccountProgram>();
  const [loading, setLoading] = useState(true);
  const [guest, setGuest] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void api.agentAccountProgram(controller.signal).then(value => setData(agentAccountProgramSchema.parse(value))).catch(cause => {
      if (controller.signal.aborted) return;
      if (cause instanceof MarketplaceApiError && cause.status === 401) setGuest(true);
      else setError(errorMessage(cause));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api]);

  async function activate() {
    if (!data || working) return;
    setWorking(true);
    setError("");
    try {
      const csrf = signInCsrf();
      if (!csrf) throw new Error("Войдите в личный аккаунт повторно");
      setData(agentAccountProgramSchema.parse(await api.activateAgentProgram(data.account.id, csrf)));
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setWorking(false); }
  }

  async function refreshProgram() {
    const expectedId = data?.account.id;
    const updated = agentAccountProgramSchema.parse(await api.agentAccountProgram());
    if (updated.account.id === expectedId) {
      setData(current => current?.account.id === expectedId ? updated : current);
    }
  }

  const program = data?.program;
  const invitation = program?.status === "ACTIVE"
    ? `${window.location.origin}/register?role=supplier&agent=${encodeURIComponent(program.code)}` : null;

  return <main style={{ maxWidth: 780, margin: "0 auto", padding: "var(--dm-space-6) var(--dm-space-4)" }}>
    <a href="/catalog">← Вернуться к каталогу</a>
    <h1>Агентская программа</h1>
    {loading ? <LoadingState label="Загружаем агентский кабинет" /> : null}
    {error ? <p role="alert">{error}</p> : null}
    {guest ? <DmButton as="a" href={signIn} appearance="primary">Войти в личный аккаунт</DmButton> : null}
    {data ? <DmSurface variant="section">
      <p>Аккаунт {data.account.displayName} · <a href={`${signIn}&signedOut=1`}>Сменить аккаунт</a></p>
      {program?.status === "NOT_ENROLLED" ? <>
        <p>Подключитесь, чтобы приглашать новых поставщиков и видеть статус каждого приглашения.</p>
        <DmButton appearance="primary" disabled={working} onClick={() => void activate()}>Подключиться к программе</DmButton>
      </> : null}
      {program?.status === "INACTIVE" ? <p>Участие в программе приостановлено.</p> : null}
      {program?.status === "ACTIVE" && invitation ? <>
        <AgentAgreement key={data.account.id} api={api} accountId={data.account.id} csrfToken={signInCsrf} />
        <h2>Приглашение поставщика</h2>
        <p>Персональный код <strong>{program.code}</strong></p>
        <p><a href={invitation} style={{ overflowWrap: "anywhere" }}>{invitation}</a></p>
        <DmButton onClick={async () => {
          try { await navigator.clipboard.writeText(invitation); setCopied(true); }
          catch { setError("Скопируйте ссылку из строки приглашения"); }
        }}>Скопировать ссылку</DmButton>
        {copied ? <p role="status">Ссылка скопирована</p> : null}
        <h2>Привлечённые поставщики</h2>
        {program.suppliers.length ? <ul>{program.suppliers.map(supplier => <li key={supplier.id}>
          <h3>{supplier.name}</h3>
          <p>{statusLabels[supplier.status]}</p>
          {supplier.windowStartsAt && supplier.windowEndsAt ? <p>
            <time dateTime={supplier.windowStartsAt}>{date.format(new Date(supplier.windowStartsAt))}</time> — <time dateTime={supplier.windowEndsAt}>{date.format(new Date(supplier.windowEndsAt))}</time>
          </p> : null}
        </li>)}</ul> : <p>У вас пока нет привлечённых поставщиков.</p>}
        <AgentReconciliation key={data.account.id} api={api} accountId={data.account.id} csrfToken={signInCsrf} refreshProgram={refreshProgram} />
      </> : null}
    </DmSurface> : null}
  </main>;
}
