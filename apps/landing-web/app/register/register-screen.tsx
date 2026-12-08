"use client";
import { agentCodeSchema, authRegistrationAcceptedSchema } from "@marketplace/schemas";
import { withWorkspaceReturn } from "@marketplace/schemas/product-navigation";
import { useProductReturn } from "../use-product-return";
import styles from "../auth-split.module.css";
import { RegistrationHeading } from "./registration-heading";
import { RegistrationEmailCorrection } from "./registration-email-correction";
import { registrationErrors } from "../auth-validation";

import {
  DmButton,
  DmField,
  DmInput,
} from "@marketplace/ui";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { AuthBrand, AuthNotice, AuthRolePicker } from "../auth-components";
import {
  type AuthCapability,
  type AuthFeedback,
  authRequest,
  feedbackFromError,
  buyerAppUrl,
} from "../auth-client";

type RegistrationResult = {
  registrationToken: string | null;
  registration: {
    email: string;
    capability: AuthCapability;
    expiresAt: string;
  };
};

type RegistrationForm = {
  ownerDisplayName: string;
  email: string;
  password: string;
  organizationDisplayName: string;
  bin: string;
};

const initialForm: RegistrationForm = {
  ownerDisplayName: "",
  email: "",
  password: "",
  organizationDisplayName: "",
  bin: "",
};

export default function RegisterPage() {
  const returnTo = useProductReturn();
  const [capability, setCapability] = useState<AuthCapability>("BUYER");
  const [form, setForm] = useState(initialForm);
  const [passwordConfirmation, setPasswordConfirmation] = useState("");
  const [agentCode, setAgentCode] = useState("");
  const [agentCodeSource, setAgentCodeSource] = useState<"MANUAL" | "LINK">("MANUAL");
  const [registeredEmail, setRegisteredEmail] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<"LOCAL_FILE" | "PROVIDER" | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [feedback, setFeedback] = useState<AuthFeedback | null>(null);
  const idempotencyKey = useRef<string | null>(null);
  const registrationToken = useRef<string | null>(null);
  const [correctingEmail, setCorrectingEmail] = useState(false);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.get("role") !== "supplier") return;
    setCapability("SUPPLIER");
    const invitation = agentCodeSchema.safeParse(query.get("agent"));
    if (invitation.success) {
      setAgentCode(invitation.data);
      setAgentCodeSource("LINK");
    }
  }, []);

  const errors = useMemo(() => registrationErrors(form, passwordConfirmation), [form, passwordConfirmation]);
  const normalizedAgentCode = capability === "SUPPLIER" ? agentCode.trim() : "";
  const agentCodeError = normalizedAgentCode && !agentCodeSchema.safeParse(normalizedAgentCode).success ? "Введите 16 символов кода агента" : undefined;
  const canSubmit = !agentCodeError && Object.values(errors).every((value) => !value);

  const update = <Key extends keyof RegistrationForm>(
    key: Key,
    value: RegistrationForm[Key],
  ) => setForm((current) => ({ ...current, [key]: value }));

  const createRegistration = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setSubmitted(true);
    setFeedback(null);
    if (!canSubmit) {
      setFeedback({
        kind: "error",
        message: "Проверьте отмеченные поля.",
      });
      return;
    }

    setBusy(true);
    try {
      idempotencyKey.current ??= crypto.randomUUID();
      const result = await authRequest<RegistrationResult>(
        "/onboarding/registrations",
        {
          ...form,
          termsAccepted: true,
          privacyAccepted: true,
          marketingConsent: false,
          email: form.email.trim().toLowerCase(),
          capability,
          ...(normalizedAgentCode ? { agentCode: normalizedAgentCode, agentCodeSource } : {}),
          consentVersion: "2026-07-17",
          source: "landing_registration",
          idempotencyKey: idempotencyKey.current,
        },
      );
      if (!result.registrationToken) {
        throw new Error(
          "Эта заявка уже завершена или истекла. Войдите в аккаунт либо обратитесь в поддержку.",
        );
      }
      registrationToken.current = result.registrationToken;
      const accepted = authRegistrationAcceptedSchema.parse(await authRequest("/auth/register", {
        email: form.email.trim().toLowerCase(),
        displayName: form.ownerDisplayName,
        password: form.password,
        registrationToken: result.registrationToken,
        returnTo,
      }));
      setDelivery(accepted.delivery);
      setRegisteredEmail(result.registration.email);
    } catch (cause) {
      setFeedback(
        feedbackFromError(cause, "Не удалось создать аккаунт. Попробуйте ещё раз."),
      );
    } finally {
      setBusy(false);
    }
  };

  if (registeredEmail) {
    return (
      <main className="authUtilityPage">
        <section
          className="authUtilityCard registrationComplete"
          aria-labelledby="registration-complete-title"
        >
          <AuthBrand />
          <h1 id="registration-complete-title">{delivery === "LOCAL_FILE" ? "Письмо сохранено локально" : "Проверьте почту"}</h1>
          <p>
            {delivery === "LOCAL_FILE" ? "Тестовое письмо для " : "Мы передали на доставку письмо для "}<strong>{registeredEmail}</strong>. Перейдите
            по ссылке в письме — после подтверждения откроется кабинет{" "}
            {capability === "SUPPLIER" ? "поставщика" : "клиники"}.
          </p>
          <div className="authChecklist">
            <span>{delivery === "LOCAL_FILE" ? "Письмо не отправлялось в интернет. Откройте JSON-файл в папке .tmp/auth-mail локального API или попросите оператора тестового стенда." : "Проверьте папку «Спам», если письма нет во входящих."}</span>
            <span>Ссылка ограничена по времени и используется один раз.</span>
          </div>
          {correctingEmail && registrationToken.current ? <RegistrationEmailCorrection
            initialEmail={registeredEmail} registrationToken={registrationToken.current} password={form.password} returnTo={returnTo}
            onAccepted={result => { setRegisteredEmail(result.email); setDelivery(result.delivery); setCorrectingEmail(false); }}
            onCancel={() => setCorrectingEmail(false)}
          /> : <div className="registrationActions">
            <DmButton as="a" appearance="primary" className="primary registrationPrimary" href={withWorkspaceReturn("/login", returnTo)}>
              Перейти ко входу
            </DmButton>
            <DmButton
              type="button"
              appearance="subtle"
              onClick={() => {
                setCorrectingEmail(true);
              }}
            >
              Исправить email
            </DmButton>
          </div>}
        </section>
      </main>
    );
  }

  return (
    <main className={`registrationPage ${styles.split}`}>
      <aside className={`registrationAside ${styles.registerAside}`}>
        <RegistrationHeading isSupplier={capability === "SUPPLIER"} />
        <ol aria-label="Этапы регистрации">
          <li data-active="true">Реквизиты организации</li>
          <li>Подтверждение email</li>
          <li>Настройка кабинета</li>
        </ol>
      </aside>
      <section className={`registrationCard ${styles.registerCard} ${styles.formSurface}`} aria-labelledby="register-title">
        <div className={styles.registerTop}>
          <a className={`backLink ${styles.catalogReturn}`} href={`${buyerAppUrl.replace(/\/$/, "")}/catalog`}>
            <span aria-hidden="true">←</span> Вернуться к каталогу
          </a>
        </div>
        <h2 id="register-title">Создайте профиль</h2>
        <p className="formLead">
          Выберите роль и укажите сведения точно как в регистрационных
          документах.
        </p>
        <AuthRolePicker
          value={capability}
          onChange={value => { idempotencyKey.current = null; setCapability(value); }}
          disabled={busy}
          registration
        />
        <form
          onSubmit={createRegistration}
          className="registrationForm"
          noValidate
        >
          <DmField
            typography="auth"
            label="ФИО владельца"
            required
            validationState={submitted && errors.ownerDisplayName ? "error" : "none"}
            validationMessage={submitted ? errors.ownerDisplayName : undefined}
          >
            <DmInput
              value={form.ownerDisplayName}
              onChange={(_, data) => update("ownerDisplayName", data.value)}
              autoComplete="name"
              minLength={2}
              maxLength={50}
              disabled={busy}
              required
            />
          </DmField>
          <DmField
            typography="auth"
            label="Рабочий email"
            required
            validationState={submitted && errors.email ? "error" : "none"}
            validationMessage={submitted ? errors.email : undefined}
          >
            <DmInput
              type="email"
              value={form.email}
              onChange={(_, data) => update("email", data.value)}
              autoComplete="email"
              disabled={busy}
              required
            />
          </DmField>
          <DmField
            label="Название в кабинете"
            typography="auth"
            required
            validationState={
              submitted && errors.organizationDisplayName ? "error" : "none"
            }
            validationMessage={
              submitted ? errors.organizationDisplayName : undefined
            }
          >
            <DmInput
              value={form.organizationDisplayName}
              minLength={2}
              maxLength={50}
              onChange={(_, data) =>
                update("organizationDisplayName", data.value)
              }
              disabled={busy}
              required
            />
          </DmField>
          <DmField
            label={capability === "SUPPLIER" ? "БИН или ИИН" : "БИН"}
            typography="auth"
            required
            validationState={submitted && errors.bin ? "error" : "none"}
            validationMessage={submitted ? errors.bin : undefined}
          >
            <DmInput
              aria-label={capability === "SUPPLIER" ? "БИН или ИИН" : "БИН"}
              placeholder="12 цифр без пробелов"
              inputMode="numeric"
              maxLength={12}
              value={form.bin}
              onChange={(_, data) =>
                update("bin", data.value.replace(/\D/g, ""))
              }
              disabled={busy}
              required
            />
          </DmField>
          {capability === "SUPPLIER" ? <div style={{ gridColumn: "1 / -1" }}>
            <DmField label="Код агента (необязательно)" typography="auth"
              validationState={submitted && agentCodeError ? "error" : "none"}
              validationMessage={submitted ? agentCodeError : undefined}>
              <DmInput value={agentCode} maxLength={16} autoComplete="off" spellCheck={false} disabled={busy}
                onChange={(_, data) => {
                  idempotencyKey.current = null;
                  setAgentCode(data.value.toUpperCase());
                  setAgentCodeSource("MANUAL");
                }} />
            </DmField>
          </div> : null}
          <DmField
            typography="auth"
            label="Пароль"
            hint="Минимум 8 символов и одна заглавная латинская буква (A–Z) и одна цифра"
            required
            validationState={submitted && errors.password ? "error" : "none"}
            validationMessage={submitted ? errors.password : undefined}
          >
            <DmInput
              type="password"
              value={form.password}
              onChange={(_, data) => update("password", data.value)}
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              disabled={busy}
              required
            />
          </DmField>
          <DmField
            typography="auth"
            label="Подтвердите пароль"
            required
            validationState={submitted && errors.passwordConfirmation ? "error" : "none"}
            validationMessage={submitted ? errors.passwordConfirmation : undefined}
          >
            <DmInput
              type="password"
              autoComplete="new-password"
              maxLength={128}
              value={passwordConfirmation}
              onChange={(_, data) => setPasswordConfirmation(data.value)}
              disabled={busy}
              required
            />
          </DmField>
          <DmButton
            type="submit"
            appearance="primary"
            className={`wide registrationSubmit ${styles.submitAction}`}
            disabled={busy}
          >
            {busy ? "Создаём профиль…" : "Создать профиль"}
          </DmButton>
          {feedback ? (
            <div className="wide">
              <AuthNotice feedback={feedback} />
            </div>
          ) : null}
          <p className={`wide ${styles.registrationConsent}`}>
            Нажимая «Создать профиль», вы принимаете <a href="/legal/registration" target="_blank" rel="noreferrer"><strong><u>условия регистрации</u></strong></a>.
          </p>
        </form>
      </section>
    </main>
  );
}
