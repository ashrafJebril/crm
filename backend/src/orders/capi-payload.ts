import { createHash } from "node:crypto";

/**
 * respond.io parity — Meta Conversions API for **business messaging**
 * (https://developers.facebook.com/docs/marketing-api/conversions-api/business-messaging).
 *
 * Pure helpers: the event shape, the per-channel `user_data` and Meta's
 * WhatsApp rule (a WhatsApp event needs the `ctwa_clid` of a click-to-WhatsApp
 * ad, sent within 7 days of the click; Messenger and Instagram have no such
 * limit). Nothing here reads the database or the network.
 */

export type CapiEventName = "Purchase" | "Lead";
export type MessagingChannel = "whatsapp" | "messenger" | "instagram";

/** Retry schedule after a failed send (attempt 1 failed → +1m, … attempt 5 → +12h); attempt 6 failing → dead. */
export const CAPI_BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 12 * 3_600_000] as const;
export const CAPI_MAX_ATTEMPTS = CAPI_BACKOFF_MS.length + 1;
/** Meta: a WhatsApp business-messaging event must come within 7 days of the ad click. */
export const WA_CLICK_WINDOW_MS = 7 * 86_400_000;

/** Why an event was stored as `skipped` (shown in the monitoring table). */
export type CapiSkipReason =
  | "capi_disabled"
  | "no_dataset"
  | "no_token"
  | "no_conversation"
  | "unsupported_channel"
  | "no_meta_identity"
  | "no_page_id"
  | "no_ig_account_id"
  | "wa_not_from_ad"
  | "wa_click_expired";

/** Conversation.channel → Meta's `messaging_channel` (null = not a Meta messaging channel). */
export function messagingChannelOf(channel: string | null | undefined): MessagingChannel | null {
  const c = (channel ?? "").toLowerCase();
  if (c === "whatsapp") return "whatsapp";
  if (c === "facebook" || c === "messenger") return "messenger";
  if (c === "instagram") return "instagram";
  return null;
}

export const sha256 = (v: string): string => createHash("sha256").update(v).digest("hex");

/** Meta's phone normalization: digits only with the country code, no leading `+`/`00`. */
export function normalizePhone(phone: string | null | undefined): string | null {
  let d = String(phone ?? "").replace(/\D+/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  return d.length >= 7 && d.length <= 15 ? d : null;
}

export function normalizeEmail(email: string | null | undefined): string | null {
  const e = String(email ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

/** A Meta numeric id (page id, PSID, IG account id, IGSID, WABA id). Zernio ids are not numeric. */
export const metaId = (v: unknown): string | null => (typeof v === "string" && /^\d{3,32}$/.test(v) ? v : null);

export interface IdentityInput {
  channel: MessagingChannel;
  /** The conversation's Channel row (kind/provider/externalId/config). */
  channelRow: { provider: string; externalId: string | null; config: unknown } | null;
  contact: { externalSource: string | null; externalId: string | null; phone: string | null; email: string | null };
  /** The attributed (or latest) ad referral: WhatsApp needs its ctwa_clid. */
  referral: { ctwaClid: string | null; referredAt: Date } | null;
  /** Fallback Facebook Page id (the Meta Ads connection's page). */
  fallbackPageId?: string | null;
  eventEnd: Date;
}

export type IdentityResult =
  | { ok: true; userData: Record<string, unknown> }
  | { ok: false; reason: CapiSkipReason };

const configOf = (c: unknown): Record<string, unknown> => (c && typeof c === "object" && !Array.isArray(c) ? (c as Record<string, unknown>) : {});

/**
 * `user_data` per channel:
 *  - WhatsApp: `ctwa_clid` (required, from the click) + `whatsapp_business_account_id` when known + `ph`;
 *  - Messenger: `page_id` + `page_scoped_user_id`;
 *  - Instagram: `ig_account_id` + `ig_sid`.
 * Hashed `ph` / `em` are added whenever the contact has them.
 */
export function buildUserData(i: IdentityInput): IdentityResult {
  const cfg = configOf(i.channelRow?.config);
  const isMetaProvider = i.channelRow?.provider === "meta";
  const ownId = isMetaProvider ? metaId(i.channelRow?.externalId) : null;
  const hashed: Record<string, unknown> = {};
  const ph = normalizePhone(i.contact.phone);
  if (ph) hashed.ph = [sha256(ph)];
  const em = normalizeEmail(i.contact.email);
  if (em) hashed.em = [sha256(em)];

  if (i.channel === "whatsapp") {
    const clid = i.referral?.ctwaClid ?? null;
    if (!clid || !i.referral) return { ok: false, reason: "wa_not_from_ad" };
    if (i.eventEnd.getTime() - i.referral.referredAt.getTime() > WA_CLICK_WINDOW_MS) return { ok: false, reason: "wa_click_expired" };
    const waba = metaId(cfg.wabaId);
    return { ok: true, userData: { ...(waba ? { whatsapp_business_account_id: waba } : {}), ctwa_clid: clid, ...hashed } };
  }

  const psid = metaId(i.contact.externalId);
  if (i.channel === "messenger") {
    if (!psid) return { ok: false, reason: "no_meta_identity" };
    const pageId = ownId ?? metaId(cfg.pageId) ?? metaId(i.fallbackPageId ?? null);
    if (!pageId) return { ok: false, reason: "no_page_id" };
    return { ok: true, userData: { page_id: pageId, page_scoped_user_id: psid, ...hashed } };
  }

  if (!psid) return { ok: false, reason: "no_meta_identity" };
  const igAccount = ownId ?? metaId(cfg.igAccountId) ?? metaId(cfg.igUserId) ?? metaId(cfg.instagramAccountId);
  if (!igAccount) return { ok: false, reason: "no_ig_account_id" };
  return { ok: true, userData: { ig_account_id: igAccount, ig_sid: psid, ...hashed } };
}

export interface CapiServerEvent {
  event_name: CapiEventName;
  event_time: number;
  event_id: string;
  action_source: "business_messaging";
  messaging_channel: MessagingChannel;
  user_data: Record<string, unknown>;
  custom_data?: { value: number; currency: string };
}

export function buildServerEvent(input: {
  eventName: CapiEventName;
  eventId: string;
  at: Date;
  channel: MessagingChannel;
  userData: Record<string, unknown>;
  value?: number | null;
  currency?: string | null;
}): CapiServerEvent {
  const ev: CapiServerEvent = {
    event_name: input.eventName,
    event_time: Math.floor(input.at.getTime() / 1000),
    event_id: input.eventId,
    action_source: "business_messaging",
    messaging_channel: input.channel,
    user_data: input.userData,
  };
  if (input.eventName === "Purchase" || (input.value != null && input.currency)) {
    ev.custom_data = { value: Number(input.value ?? 0), currency: (input.currency ?? "JOD").toUpperCase() };
  }
  return ev;
}

/** The request body for `POST /{dataset}/events` (the token is added only at send time). */
export function eventsBody(events: CapiServerEvent[], testEventCode?: string | null): Record<string, unknown> {
  return { data: events, ...(testEventCode ? { test_event_code: testEventCode } : {}) };
}

/** When a failed attempt number `attempts` (1-based) may run again, or null = dead. */
export function nextAttemptAfter(attempts: number, now: Date): Date | null {
  if (attempts >= CAPI_MAX_ATTEMPTS) return null;
  const wait = CAPI_BACKOFF_MS[Math.max(0, attempts - 1)];
  return new Date(now.getTime() + wait);
}
