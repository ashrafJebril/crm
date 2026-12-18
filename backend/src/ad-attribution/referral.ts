/**
 * SP-15: ad referral parsing (pure).
 *
 * WhatsApp (click-to-WhatsApp). Meta-direct puts the referral on
 * `entry[].changes[].value.messages[].referral`. Zernio forwards it verbatim
 * as `metadata.referral`, next to its own attribution `metadata.ad` (ruling 2:
 * `metadata` is read at the payload root or under `message`; the location is
 * unverified, ruling 13).
 *
 * Messenger and Instagram send another object (Meta: `messaging_referrals`
 * and the Instagram webhook examples):
 * `{ ref, ad_id, source: "ADS", type: "OPEN_THREAD", ads_context_data: {
 * ad_title, photo_url, video_url, post_id } }`. It rides the first message of
 * a new thread (`messaging[].message.referral`; Zernio `metadata.referral`)
 * or, for a click in an existing thread, arrives alone (`messaging[].referral`;
 * Zernio `referral.received` with the object at the payload root). Without an
 * `ad_id` it is an m.me / ig.me link, not an ad, and nothing is captured.
 *
 * Rules (Review Focus 1, "never fake attribution"):
 *  - a field Meta did not send stays null;
 *  - a value of the wrong type, over its cap, or (URLs) not `https:` is
 *    dropped to null, never truncated;
 *  - Zernio's names are used only when `metadata.ad.synced === true`, because
 *    an unsynced `name` is Meta's headline, not an ad name (ruling 3).
 *
 * `raw` is the provider's attribution object as received, kept next to the
 * modelled fields so one we do not read yet is not lost. It follows the same
 * rule: stored whole or not at all (`rawReferral`).
 */

export const HEADLINE_MAX = 512;
export const BODY_MAX = 4_000;
export const WELCOME_MAX = 4_000;
export const URL_MAX = 2_048;
export const CTWA_CLID_MAX = 512;
export const NAME_MAX = 512;
/** `referralRaw`: the serialized object's length cap (UTF-16 units). */
export const RAW_MAX = 16_384;
/** Meta ad / post ids: digits, sometimes `<page>_<post>`; never free text. */
const SOURCE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
/** `ad` | `post`; any other lowercase token is kept verbatim. */
const TOKEN = /^[a-z_]{1,32}$/;

export interface ReferralNames {
  adName: string | null;
  adSetName: string | null;
  campaignName: string | null;
  /** `act_<digits>`, or null. */
  adAccountId: string | null;
}

export interface NormalizedReferral {
  sourceId: string;
  sourceType: string;
  headline: string | null;
  body: string | null;
  mediaType: string | null;
  /** The creative to show: `image_url` for an image ad, `thumbnail_url` for a video ad. */
  mediaUrl: string | null;
  videoUrl: string | null;
  sourceUrl: string | null;
  welcomeText: string | null;
  ctwaClid: string | null;
  /** Zernio synced attribution only; null otherwise (Meta never sends names). */
  names: ReferralNames | null;
  /**
   * As received: Meta's `referral` object, or Zernio's `{ referral, ad }`.
   * Null when over RAW_MAX or not storable as JSONB.
   */
  raw: Record<string, unknown> | null;
}

/** Why a present referral was not captured (logged as a key, never the payload). */
export type ReferralDropKey = "referral_missing_source_id" | "referral_missing_source_type";
export type OnDrop = (key: ReferralDropKey) => void;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** A non-empty string within `max`, as sent; anything else is null. */
export function capText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  if (v.trim() === "" || v.length > max) return null;
  return v;
}

/** An absolute `https:` URL within URL_MAX, as sent; anything else is null. */
export function httpsUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length === 0 || v.length > URL_MAX) return null;
  try {
    return new URL(v).protocol === "https:" ? v : null;
  } catch {
    return null;
  }
}

function sourceIdOf(v: unknown): string | null {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return String(v);
  return typeof v === "string" && SOURCE_ID.test(v) ? v : null;
}

function tokenOf(v: unknown): string | null {
  return typeof v === "string" && TOKEN.test(v) ? v : null;
}

/** `act_123` or `123` → `act_123`; anything else null. */
export function adAccountIdOf(v: unknown): string | null {
  const s = typeof v === "number" && Number.isSafeInteger(v) ? String(v) : v;
  if (typeof s !== "string") return null;
  if (/^act_\d{1,32}$/.test(s)) return s;
  if (/^\d{1,32}$/.test(s)) return `act_${s}`;
  return null;
}

/** The creative link a referral shows: image → `image_url`, video → `thumbnail_url`. */
export function creativeLink(ref: Obj): string | null {
  const type = tokenOf(ref.media_type);
  if (type === "video") return httpsUrl(ref.thumbnail_url);
  if (type === "image") return httpsUrl(ref.image_url);
  // Unknown or missing media_type: whichever still image Meta sent.
  return httpsUrl(ref.image_url) ?? httpsUrl(ref.thumbnail_url);
}

/**
 * A detached copy of a provider object for `AdReferral.referralRaw`, or null.
 * Whole or nothing: an object over RAW_MAX is dropped, never truncated.
 * Postgres JSONB refuses `\u0000` inside a string, and a refused insert
 * would lose the touch itself, so such an object is dropped too.
 */
export function rawReferral(v: unknown): Record<string, unknown> | null {
  if (!isObj(v)) return null;
  try {
    const json = JSON.stringify(v);
    if (json.length > RAW_MAX || json.includes("\\u0000")) return null;
    const copy: unknown = JSON.parse(json);
    return isObj(copy) && Object.keys(copy).length > 0 ? copy : null;
  } catch {
    return null;
  }
}

/** The Messenger / Instagram object: none of WhatsApp's `source_*` keys, and one of its own. */
function isMessengerShape(raw: Obj): boolean {
  if (raw.source_id !== undefined || raw.source_type !== undefined) return false;
  return (
    raw.ad_id !== undefined ||
    raw.source !== undefined ||
    raw.type !== undefined ||
    raw.ref !== undefined ||
    isObj(raw.ads_context_data)
  );
}

/**
 * Messenger / Instagram. An `ad_id` (or Zernio's own ad id) makes it an ad;
 * without one it is a link referral and is skipped without a drop key.
 * Meta sends no body, landing URL or click id here, so those stay null.
 */
function parseMessengerObject(
  raw: Obj,
  fallback: { sourceId?: string | null },
): Omit<NormalizedReferral, "names" | "raw"> | null {
  const sourceId = sourceIdOf(raw.ad_id) ?? fallback.sourceId ?? null;
  if (!sourceId) return null;
  const ctx = isObj(raw.ads_context_data) ? raw.ads_context_data : {};
  const photo = httpsUrl(ctx.photo_url);
  const video = httpsUrl(ctx.video_url);
  return {
    sourceId,
    sourceType: "ad",
    headline: capText(ctx.ad_title, HEADLINE_MAX),
    body: null,
    mediaType: video ? "video" : photo ? "image" : null,
    mediaUrl: photo,
    videoUrl: video,
    sourceUrl: null,
    welcomeText: null,
    ctwaClid: null,
  };
}

/** Meta's `referral` object (also Zernio's verbatim `metadata.referral`), in either shape. */
function parseReferralObject(
  raw: Obj,
  fallback: { sourceId?: string | null; sourceType?: string | null },
  onDrop?: OnDrop,
): Omit<NormalizedReferral, "names" | "raw"> | null {
  if (isMessengerShape(raw)) return parseMessengerObject(raw, fallback);
  const sourceId = sourceIdOf(raw.source_id) ?? fallback.sourceId ?? null;
  if (!sourceId) {
    onDrop?.("referral_missing_source_id");
    return null;
  }
  const sourceType = tokenOf(raw.source_type) ?? fallback.sourceType ?? null;
  if (!sourceType) {
    onDrop?.("referral_missing_source_type");
    return null;
  }
  const welcome = isObj(raw.welcome_message) ? raw.welcome_message.text : undefined;
  return {
    sourceId,
    sourceType,
    headline: capText(raw.headline, HEADLINE_MAX),
    body: capText(raw.body, BODY_MAX),
    mediaType: tokenOf(raw.media_type),
    mediaUrl: creativeLink(raw),
    videoUrl: httpsUrl(raw.video_url),
    sourceUrl: httpsUrl(raw.source_url),
    welcomeText: capText(welcome, WELCOME_MAX),
    ctwaClid: capText(raw.ctwa_clid, CTWA_CLID_MAX),
  };
}

/**
 * Meta-direct: WhatsApp `messages[].referral`, or the Messenger / Instagram
 * `referral` object. Null when absent, unusable or not an ad.
 */
export function parseMetaReferral(raw: unknown, onDrop?: OnDrop): NormalizedReferral | null {
  if (!isObj(raw)) return null;
  const ref = parseReferralObject(raw, {}, onDrop);
  return ref ? { ...ref, names: null, raw: rawReferral(raw) } : null;
}

/**
 * The Zernio `metadata` that carries attribution: root first, then
 * `message.metadata`. A `referral.received` event (Messenger / Instagram, no
 * message) has no such metadata: its referral is at the payload root.
 */
export function zernioAttributionMetadata(evt: unknown): Obj | null {
  if (!isObj(evt)) return null;
  const message = isObj(evt.message) ? evt.message : null;
  for (const m of [evt.metadata, message?.metadata]) {
    if (isObj(m) && (isObj(m.referral) || isObj(m.ad))) return m;
  }
  return isObj(evt.referral) ? { referral: evt.referral } : null;
}

/**
 * Zernio `message.received` / `conversation.started` / `referral.received`. `names` only when
 * `metadata.ad.synced === true`. `metadata.ad.adId` is the fallback ad id
 * when the verbatim referral has no `source_id`.
 *
 * Review I1: an ad-only `metadata.ad` (no referral object) may be Zernio's
 * conversation-level attribution repeated on every webhook, so it counts as a
 * click only on `conversation.started`, never on a `message.received`.
 */
export function parseZernioReferral(evt: unknown, onDrop?: OnDrop): NormalizedReferral | null {
  const meta = zernioAttributionMetadata(evt);
  if (!meta) return null;
  if (!isObj(meta.referral)) {
    const type = isObj(evt) ? evt.type ?? evt.event : undefined;
    if (type !== "conversation.started") return null;
  }
  const ad = isObj(meta.ad) ? meta.ad : null;
  const adId = ad ? sourceIdOf(ad.adId) : null;
  const raw = isObj(meta.referral) ? meta.referral : {};
  // Zernio's attribution object only exists for an ad, so an ad id taken from
  // it is an "ad"; a referral's own source_type always wins.
  const ref = parseReferralObject(raw, { sourceId: adId, sourceType: adId ? "ad" : null }, onDrop);
  if (!ref) return null;
  let names: ReferralNames | null = null;
  // Names describe Zernio's ad; never attach them to a different referral ad.
  if (ad && ad.synced === true && (!adId || adId === ref.sourceId)) {
    const n: ReferralNames = {
      adName: capText(ad.name, NAME_MAX),
      adSetName: capText(ad.adSetName, NAME_MAX),
      campaignName: capText(ad.campaignName, NAME_MAX),
      adAccountId: adAccountIdOf(ad.adAccountId),
    };
    if (n.adName || n.adSetName || n.campaignName || n.adAccountId) names = n;
  }
  const kept = { ...(isObj(meta.referral) ? { referral: meta.referral } : {}), ...(ad ? { ad } : {}) };
  return { ...ref, names, raw: rawReferral(kept) };
}
