// Rules for NEW passwords (signup, password reset, temporary-password change).
// Login does not apply them. A byte-identical copy lives at
// functions/src/shared/passwordRules.ts for any server code that sets a password.
export const MIN_PASSWORD_LENGTH = 8;

export const PASSWORD_RULES_HINT = `At least ${MIN_PASSWORD_LENGTH} characters, with at least one letter and one number.`;

/** Returns the first rule the password breaks, or null. */
export function passwordRuleError(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (!/[A-Za-z]/.test(password)) return 'Password must include at least one letter.';
  if (!/[0-9]/.test(password)) return 'Password must include at least one number.';
  return null;
}

export function newPasswordError(password: string, confirmPassword: string): string | null {
  if (!password || !confirmPassword) return 'Please fill in both password fields.';
  if (password !== confirmPassword) return 'Passwords do not match.';
  return passwordRuleError(password);
}
