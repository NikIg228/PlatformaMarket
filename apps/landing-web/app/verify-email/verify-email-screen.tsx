"use client";

import { DmButton, LoadingState } from "@marketplace/ui";
import { useEffect, useRef, useState } from "react";
import { AuthBrand, AuthNotice } from "../auth-components";
import { withWorkspaceReturn } from "@marketplace/schemas/product-navigation";
import { useProductReturn } from "../use-product-return";
import { MfaStep } from "../login/mfa-step";
import {
  type AuthFeedback,
  type AuthSession,
  authRequest,
  feedbackFromError,
  MfaRequiredError,
  openWorkspace,
} from "../auth-client";

export default function VerifyEmailPage() {
  const returnTo = useProductReturn();
  const [checking, setChecking] = useState(true);
  const [feedback, setFeedback] = useState<AuthFeedback | null>(null);
  const [mfaSession, setMfaSession] = useState<AuthSession | null>(null);
  const started = useRef(false);
  const verifiedSession = useRef<AuthSession | null>(null);

  const continueToWorkspace = async (session: AuthSession) => {
    setChecking(true);
    setFeedback(null);
    setMfaSession(null);
    verifiedSession.current = session;
    try {
      await openWorkspace(session, undefined, undefined, returnTo);
    } catch (cause) {
      if (cause instanceof MfaRequiredError) {
        setMfaSession(session);
        setChecking(false);
        return;
      }
      setFeedback(
        feedbackFromError(
          cause,
          "Email подтверждён, но кабинет не открылся. Повторите переход.",
        ),
      );
      setChecking(false);
    }
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const token = new URLSearchParams(window.location.search).get("token");
    if (!token) {
      setFeedback({
        kind: "error",
        message:
          "Ссылка подтверждения неполная. Откройте ссылку из письма ещё раз.",
      });
      setChecking(false);
      return;
    }

    void authRequest<AuthSession>("/auth/email/verify", { token })
      .then(continueToWorkspace)
      .catch((cause: unknown) => {
        setFeedback(
          feedbackFromError(cause, "Не удалось подтвердить рабочий email"),
        );
        setChecking(false);
      });
  }, []);

  return (
    <main className="authUtilityPage">
      <section className="authUtilityCard" aria-labelledby="verify-title">
        <AuthBrand />
        <p className="eyebrow">Подтверждение email</p>
        <h1 id="verify-title">
          {checking ? "Проверяем ссылку" : mfaSession ? "Подтвердите вход" : "Нужна ваша помощь"}
        </h1>
        {checking ? (
          <LoadingState label="Подтверждаем email и открываем кабинет" />
        ) : mfaSession ? (
          <MfaStep session={mfaSession} locale={null} onComplete={continueToWorkspace}
            onCancel={() => window.location.assign(withWorkspaceReturn("/login?signedOut=1", returnTo))} />
        ) : feedback ? (
          <AuthNotice feedback={feedback} />
        ) : null}
        {!checking && !mfaSession && verifiedSession.current ? (
          <DmButton
            type="button"
            appearance="primary"
            onClick={() => void continueToWorkspace(verifiedSession.current!)}
          >
            Повторить переход в кабинет
          </DmButton>
        ) : null}
        {!checking && !verifiedSession.current ? (
          <p className="authUtilityLead">
            Если ссылка истекла, войдите с вашим email и запросите восстановление
            доступа либо повторите регистрацию.
          </p>
        ) : null}
        {!checking && !mfaSession ? (
          <a className="authBackLink" href={withWorkspaceReturn("/login", returnTo)}>
            Перейти ко входу
          </a>
        ) : null}
      </section>
    </main>
  );
}
