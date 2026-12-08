export const MFA_REQUIRED_MESSAGE = "Multi-factor authentication is required";
export const MFA_PROTECTED_ACTION_MESSAGE = "Для этого действия включите двухфакторную аутентификацию в профиле и подтвердите вход.";

export function hasMfaAuthentication(methods: readonly string[]) {
  return methods.some(method => /^(mfa|otp|totp)$/i.test(method));
}
