/**
 * respond.io parity (parity:meta): pure helpers for `message.attachments`
 * (the structured JSON the backend stores for Messenger / Instagram /
 * WhatsApp messages). Rendering lives in AttachmentCards.tsx.
 */

export const ATTACHMENT_TYPES = [
  "image",
  "video",
  "audio",
  "file",
  "sticker",
  "ig_post",
  "ig_reel",
  "reel",
  "story_mention",
  "story_reply",
  "share",
  "template",
  "fallback",
  "unsupported",
] as const;
export type AttachmentType = (typeof ATTACHMENT_TYPES)[number];

export interface MessageAttachment {
  type: AttachmentType;
  url: string | null;
  mediaId: string | null;
  mime: string | null;
  title: string | null;
  caption: string | null;
  link: string | null;
  thumbnail: string | null;
  raw: unknown;
}

type Tx = (en: string, ar: string) => string;

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Only http(s) links are ever rendered as href/src. */
export function safeHref(v: unknown): string | null {
  const s = str(v);
  return s && /^https?:\/\//i.test(s) ? s : null;
}

/** Defensive parse of `message.attachments` (unknown JSON) → a clean list. */
export function normalizeAttachments(raw: unknown): MessageAttachment[] {
  if (!Array.isArray(raw)) return [];
  const out: MessageAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const t = String(o.type ?? "").toLowerCase();
    const type = (ATTACHMENT_TYPES as readonly string[]).includes(t) ? (t as AttachmentType) : "unsupported";
    out.push({
      type,
      url: safeHref(o.url),
      mediaId: str(o.mediaId),
      mime: str(o.mime),
      title: str(o.title),
      caption: str(o.caption),
      link: safeHref(o.link),
      thumbnail: safeHref(o.thumbnail),
      raw: o.raw ?? item,
    });
  }
  return out;
}

/** How one attachment is drawn. */
export type CardKind = "media" | "file" | "sticker" | "post" | "story" | "link" | "unsupported";

export function cardKind(a: Pick<MessageAttachment, "type">): CardKind {
  switch (a.type) {
    case "image":
    case "video":
    case "audio":
      return "media";
    case "file":
      return "file";
    case "sticker":
      return "sticker";
    case "ig_post":
    case "ig_reel":
    case "reel":
      return "post";
    case "story_mention":
    case "story_reply":
      return "story";
    case "share":
    case "template":
    case "fallback":
      return "link";
    default:
      return "unsupported";
  }
}

/** The player a media attachment needs (from its stored mime, else its type). */
export function mediaFamily(a: Pick<MessageAttachment, "type" | "mime">): "image" | "video" | "audio" | "file" {
  const m = String(a.mime ?? "").toLowerCase();
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("image/")) return "image";
  if (a.type === "video" || a.type === "ig_reel" || a.type === "reel") return "video";
  if (a.type === "audio") return "audio";
  if (a.type === "file") return "file";
  return "image";
}

/** Where the "Open on …" button goes and what it says. Null when there is no safe link. */
export function openTarget(a: MessageAttachment, tx: Tx): { href: string; label: string } | null {
  const href = a.link ?? a.url;
  if (!href) return null;
  let host = "";
  try {
    host = new URL(href).hostname.toLowerCase();
  } catch {
    return null;
  }
  const ig = a.type.startsWith("ig_") || a.type.startsWith("story_") || /(^|\.)(instagram\.com|cdninstagram\.com)$/.test(host);
  const fb = a.type === "reel" || /(^|\.)(facebook\.com|fb\.com|fbcdn\.net|fb\.watch)$/.test(host);
  if (ig) return { href, label: tx("Open on Instagram", "افتح على إنستغرام") };
  if (fb) return { href, label: tx("Open on Facebook", "افتح على فيسبوك") };
  return { href, label: tx("Open link", "افتح الرابط") };
}

/** The heading of a card. */
export function cardHeading(a: MessageAttachment, tx: Tx): string {
  switch (a.type) {
    case "ig_reel":
    case "reel":
      return tx("🎞️ Shared reel", "🎞️ ريل مُشارَك");
    case "ig_post":
      return tx("🖼️ Shared post", "🖼️ منشور مُشارَك");
    case "story_mention":
      return tx("📣 Mentioned you in a story", "📣 أشار إليك في قصة");
    case "story_reply":
      return tx("💬 Replied to your story", "💬 ردّ على قصتك");
    case "share":
      return tx("🔗 Shared link", "🔗 رابط مُشارَك");
    case "template":
      return tx("🧩 Card", "🧩 بطاقة");
    case "fallback":
      return tx("🔗 Link", "🔗 رابط");
    case "sticker":
      return tx("Sticker", "ملصق");
    case "unsupported":
      return tx("⚠️ Unsupported message", "⚠️ رسالة غير مدعومة");
    default:
      return "";
  }
}

export function unsupportedHint(tx: Tx): string {
  return tx(
    "Meta didn't share this content (for example a private account's reel or a protected story). Open the conversation in the Instagram or Facebook app to see it.",
    "ميتا لم ترسل هذا المحتوى (مثل ريل من حساب خاص أو قصة محمية). افتح المحادثة في تطبيق إنستغرام أو فيسبوك لمشاهدته.",
  );
}

/** Pretty JSON for "Show details" (never throws on cycles). */
export function rawDetails(raw: unknown): string {
  try {
    return JSON.stringify(raw, null, 2) ?? "";
  } catch {
    return String(raw);
  }
}
