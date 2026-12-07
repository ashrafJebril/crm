/**
 * AUTHENTICATION templates (one-time codes). Meta writes their message and
 * their copy-code button itself, in the template's language; the editor only
 * chooses two options, which the server turns into Meta's components.
 */

/** Meta's range for the code's expiry, in minutes. */
export const AUTH_EXPIRY_MIN = 1;
export const AUTH_EXPIRY_MAX = 90;
/** WhatsApp Manager's own default for a new template. */
export const AUTH_EXPIRY_DEFAULT = 10;

export interface AuthOptions {
  /** The "For your security, do not share this code." line. */
  addSecurityRecommendation: boolean;
  /** The "This code expires in N minutes." line; null: no such line. */
  codeExpirationMinutes: number | null;
}

/** Arabic-Indic and Persian digits as ASCII, so "٥" reads as 5. */
function asciiDigits(s: string): string {
  return s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

const inRange = (n: number) => Number.isInteger(n) && n >= AUTH_EXPIRY_MIN && n <= AUTH_EXPIRY_MAX;

/**
 * The options an existing template was saved with, read back from the text
 * Meta wrote for it (the server stores Meta's text, not the options):
 * - the expiry is the number in its footer ("This code expires in 5 minutes.");
 * - the security line is there when the body goes on after its first sentence.
 *
 * A template Meta has not listed yet has no text, so it gets the defaults.
 */
export function authOptionsFrom(t?: { body?: string | null; footer?: string | null } | null): AuthOptions {
  const body = t?.body?.trim() ?? "";
  const footer = t?.footer?.trim() ?? "";
  if (!body && !footer) {
    return { addSecurityRecommendation: true, codeExpirationMinutes: AUTH_EXPIRY_DEFAULT };
  }
  const n = Number(asciiDigits(footer).match(/\d+/)?.[0]);
  const sentences = body
    .split(/[.!?؟]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    addSecurityRecommendation: sentences.length > 1,
    codeExpirationMinutes: inRange(n) ? n : null,
  };
}

/** The expiry field: empty is no expiry line; anything but a whole 1 to 90 is refused. */
export function parseAuthExpiry(raw: string): { ok: true; minutes: number | null } | { ok: false } {
  const s = asciiDigits(raw.trim());
  if (s === "") return { ok: true, minutes: null };
  if (!/^\d+$/.test(s)) return { ok: false };
  const n = Number(s);
  return inRange(n) ? { ok: true, minutes: n } : { ok: false };
}
