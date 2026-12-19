const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Empty is allowed (email is optional); otherwise require a plausible address. */
export function isValidEmail(value: string): boolean {
  const v = value.trim();
  return v === '' || EMAIL_RE.test(v);
}

/** Normalize the form value for the API: trimmed, or null when blank. */
export function emailForApi(value: string): string | null {
  const v = value.trim();
  return v === '' ? null : v;
}
