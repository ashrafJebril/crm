/**
 * Samemha order alerts: the Samemha (WearYourArt) shop tells this CRM about
 * each new order (POST /webhooks/samemha/order), and the CRM sends a WhatsApp
 * message to the shop's own staff (the owner and the printer) from the
 * default Zernio WhatsApp number of one workspace. Everything is set in the
 * environment:
 *
 * - SAMEMHA_ORDER_SECRET: the shared secret the shop sends in
 *   `x-samemha-secret`.
 * - SAMEMHA_ORDER_PHONES: who gets the alert, E.164 numbers separated by
 *   commas. Kept here, not in the request, so the secret can never be used
 *   to message anyone else.
 * - SAMEMHA_ORDER_WORKSPACE_ID: the workspace whose WhatsApp number sends.
 *   Falls back to LOYALTY_OTP_WORKSPACE_ID (the Kewy workspace).
 * - SAMEMHA_ORDER_TEMPLATE: the approved UTILITY template's name (default
 *   `samemha_new_order`), with four body variables: {{1}} order number,
 *   {{2}} customer name, {{3}} summary, {{4}} admin link.
 * - SAMEMHA_ORDER_LANG: the template's language (default `ar`).
 */
export interface SamemhaOrderConfig {
  workspaceId: string;
  phones: string[];
  templateName: string;
  language: string;
}

export const SAMEMHA_ORDER_DEFAULT_TEMPLATE = "samemha_new_order";

const E164 = /^\+[1-9]\d{7,14}$/;

/** The settings, or null while the workspace or the phones are not set. */
export function samemhaOrderConfig(env: NodeJS.ProcessEnv = process.env): SamemhaOrderConfig | null {
  const workspaceId = env.SAMEMHA_ORDER_WORKSPACE_ID?.trim() || env.LOYALTY_OTP_WORKSPACE_ID?.trim();
  const phones = parsePhones(env.SAMEMHA_ORDER_PHONES);
  if (!workspaceId || phones.length === 0) return null;
  return {
    workspaceId,
    phones,
    templateName: env.SAMEMHA_ORDER_TEMPLATE?.trim() || SAMEMHA_ORDER_DEFAULT_TEMPLATE,
    language: env.SAMEMHA_ORDER_LANG?.trim() || "ar",
  };
}

/** Comma-separated E.164 numbers; spaces and dashes inside a number are ignored, bad entries dropped, duplicates removed. */
export function parsePhones(raw: string | undefined): string[] {
  const out = new Set<string>();
  for (const part of (raw ?? "").split(",")) {
    const phone = part.replace(/[\s-]/g, "");
    if (E164.test(phone)) out.add(phone);
  }
  return [...out];
}

/**
 * One template variable as Meta accepts it: no newlines or tabs, no runs of
 * more than four spaces, not empty, and capped in length.
 */
export function templateParam(value: string, max: number): string {
  const flat = value.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
  if (!flat) return "-";
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** `+962790000001` → `+9627…0001`, for logs and answers. */
export function maskPhone(phone: string): string {
  return phone.length > 8 ? `${phone.slice(0, 5)}…${phone.slice(-4)}` : "…";
}
