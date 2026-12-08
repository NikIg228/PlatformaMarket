"use client";

import { useEffect, useState, type FormEvent } from "react";
import { mfaVerificationResultSchema, type MfaEnrollment, type MfaStatus } from "@marketplace/schemas";
import { DmButton, DmFeedback, DmField, DmHeading, DmInput, DmSurface, DmTextarea, LoadingState } from "@marketplace/ui";
import { withWorkspaceReturn } from "@marketplace/schemas/product-navigation";
import { useWorkspace } from "./workspace";
import styles from "./account-settings.module.css";

export function ProfileMfa() {
  const { api, apiContext, role } = useWorkspace();
  const [status, setStatus] = useState<MfaStatus>();
  const [enrollment, setEnrollment] = useState<MfaEnrollment>();
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [disabling, setDisabling] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let current = true;
    void api.mfaStatus().then(result => { if (current) setStatus(result); })
      .catch(() => { if (current) setError("Не удалось проверить состояние защиты. Повторите попытку."); });
    return () => { current = false; };
  }, [api, retry]);

  async function begin() {
    if (busy) return;
    setBusy(true);
    setError("");
    try { setEnrollment(await api.enrollMfa()); }
    catch { setError("Не удалось начать настройку. Повторите попытку."); }
    finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !code.trim()) return;
    setBusy(true);
    setError("");
    try {
      if (disabling) {
        await api.disableMfa({ code: code.trim().toUpperCase() });
        window.location.replace(withWorkspaceReturn("/login?signedOut=1", `/${role}/profile`));
      } else if (enrollment) {
        const result = mfaVerificationResultSchema.parse(await api.verifyMfaEnrollment({ code: code.trim() }));
        const factor = "factor" in result ? result.factor : result;
        setStatus(current => current ? { ...current, ...factor, status: "ACTIVE" } : current);
        setRecoveryCodes(enrollment.recoveryCodes);
        setEnrollment(undefined);
        setCode("");
        try { await apiContext.getAccessToken?.(true); }
        catch { setError("Защита включена. Сохраните коды восстановления и войдите заново, если кабинет попросит."); }
      }
    } catch { setError("Не удалось подтвердить код. Проверьте его и повторите попытку."); }
    finally { setBusy(false); }
  }

  return <DmSurface className={styles.card} role="region" aria-label="Двухфакторная аутентификация">
    <DmHeading title="Двухфакторная аутентификация" />
    {!status && !error ? <LoadingState label="Проверяем состояние защиты" /> : null}
    {status ? <p>{status.enabled ? "Включена. При входе понадобится код из приложения-аутентификатора." : "Вы можете включить подтверждение входа кодом из приложения-аутентификатора."}</p> : null}
    {enrollment ? <DmField label="Ключ для добавления в приложение"><DmInput value={enrollment.secret} readOnly /></DmField> : null}
    {recoveryCodes.length ? <>
      <DmField label="Сохраните коды восстановления в безопасном месте"><DmTextarea value={recoveryCodes.join("\n")} rows={5} readOnly /></DmField>
      <DmButton onClick={() => setRecoveryCodes([])}>Коды сохранены</DmButton>
    </> : null}
    {enrollment || disabling ? <form className={styles.contact} onSubmit={submit} aria-busy={busy}>
      <DmField label={disabling ? "Код подтверждения или восстановления" : "Код из приложения"} required>
        <DmInput value={code} onChange={(_, data) => setCode(data.value)} autoComplete="one-time-code" maxLength={32} required disabled={busy} />
      </DmField>
      <div className={styles.connectorActions}>
        <DmButton type="submit" appearance="primary" disabled={busy || !code.trim()}>{disabling ? "Подтвердить отключение" : "Подтвердить включение"}</DmButton>
        <DmButton type="button" disabled={busy} onClick={() => { setDisabling(false); setEnrollment(undefined); setCode(""); setError(""); }}>Отмена</DmButton>
      </div>
    </form> : null}
    {status && !enrollment && !disabling && !recoveryCodes.length ? status.enabled
      ? <DmButton disabled={busy} onClick={() => { setDisabling(true); setError(""); }}>Отключить защиту</DmButton>
      : <DmButton disabled={busy} onClick={() => void begin()}>Настроить аутентификатор</DmButton> : null}
    {error ? <DmFeedback presentation="inline" tone="danger" title="Не удалось завершить действие" description={error} alert /> : null}
    {!status && error ? <DmButton onClick={() => { setError(""); setRetry(value => value + 1); }}>Повторить</DmButton> : null}
  </DmSurface>;
}
