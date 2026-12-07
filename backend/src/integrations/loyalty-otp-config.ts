import { createHash } from "node:crypto";

/**
 * Loyalty OTP: the Kewy loyalty platform sends its sign-up codes through this
 * CRM's WhatsApp number (POST /webhooks/loyalty/otp). Loyalty makes, keeps
 * and checks the code; the CRM only delivers it, as an approved Meta
 * AUTHENTICATION template on the default Zernio WhatsApp number of one
 * workspace. Everything is set in the environment:
 *
 * - LOYALTY_OTP_SECRET: the shared secret loyalty sends in `x-loyalty-secret`.
 * - LOYALTY_OTP_WORKSPACE_ID: the workspace whose WhatsApp number sends.
 * - LOYALTY_OTP_TEMPLATE: the template's name (default `kewy_otp`).
 * - LOYALTY_OTP_LANG_AR / LOYALTY_OTP_LANG_EN: the template language each
 *   locale is sent in (default `ar` / `en`; set both to `ar` while only the
 *   Arabic copy is approved).
 * - LOYALTY_OTP_BUTTON: how the code fills the OTP button: `url` (Meta's
 *   send shape for authentication buttons, the default), `copy_code`, or
 *   `none` for a template without a button.
 * - LOYALTY_OTP_MAX_PER_HOUR (default 1000) and
 *   LOYALTY_OTP_MAX_PER_PHONE_PER_HOUR (default 5): caps on top of
 *   loyalty's own, per process.
 */
export interface LoyaltyOtpConfig {
  workspaceId: string;
  templateName: string;
  languages: { ar: string; en: string };
  buttonSubType: "url" | "copy_code" | null;
  maxPerHour: number;
  maxPerPhonePerHour: number;
}

export const LOYALTY_OTP_DEFAULT_TEMPLATE = "kewy_otp";

/** The send to Zernio gives up before loyalty's own 10 s wait does. */
export const LOYALTY_OTP_SEND_TIMEOUT_MS = 8_000;

/**
 * A webhook with no message id yet is matched to a code sent this recently
 * to the same phone (the send's answer can arrive after its first webhook).
 */
export const LOYALTY_OTP_MATCH_WINDOW_MS = 2 * 60_000;

/** Rows older than this are deleted by the daily sweep. */
export const LOYALTY_OTP_RETENTION_MS = 30 * 24 * 60 * 60_000;

/** The settings, or null while the workspace is not set. */
export function loyaltyOtpConfig(env: NodeJS.ProcessEnv = process.env): LoyaltyOtpConfig | null {
  const workspaceId = env.LOYALTY_OTP_WORKSPACE_ID?.trim();
  if (!workspaceId) return null;
  const button = (env.LOYALTY_OTP_BUTTON ?? "url").trim().toLowerCase();
  return {
    workspaceId,
    templateName: env.LOYALTY_OTP_TEMPLATE?.trim() || LOYALTY_OTP_DEFAULT_TEMPLATE,
    languages: {
      ar: env.LOYALTY_OTP_LANG_AR?.trim() || "ar",
      en: env.LOYALTY_OTP_LANG_EN?.trim() || "en",
    },
    buttonSubType: button === "none" ? null : button === "copy_code" ? "copy_code" : "url",
    maxPerHour: positiveInt(env.LOYALTY_OTP_MAX_PER_HOUR, 1000),
    maxPerPhonePerHour: positiveInt(env.LOYALTY_OTP_MAX_PER_PHONE_PER_HOUR, 5),
  };
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** The phone's digits only: `+962 79…` and Zernio's `96279…` agree. */
export function phoneDigits(phone: string): string {
  return phone.replace(/\D/g, "");
}

/** sha256 of the phone's digits: the only form the phone is stored in. */
export function hashPhone(phone: string): string {
  return createHash("sha256").update(phoneDigits(phone)).digest("hex");
}
