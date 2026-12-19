/**
 * respond.io parity (parity:meta): Messenger / Instagram / WhatsApp attachments
 * as the structured `Message.attachments` JSON, plus a body text that gives the
 * AI and the inbox preview something meaningful for media-only messages.
 * Pure: no I/O. Re-hosting the media is the caller's job (`meta-media.ts`).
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

/** One entry of `Message.attachments`. Every key is always present (null when unknown). */
export interface MessageAttachment {
  type: AttachmentType;
  /** The provider's media URL (Meta CDN URLs expire: `mediaId` is the durable copy). */
  url: string | null;
  /** Our Media row id once re-hosted. */
  mediaId: string | null;
  mime: string | null;
  /** A card's title / a reel's or post's caption as Meta sends it in `payload.title`. */
  title: string | null;
  caption: string | null;
  /** Where "Open on Instagram/Facebook" goes. */
  link: string | null;
  thumbnail: string | null;
  /** The provider's own attachment object, for "Show details". */
  raw: unknown;
}

/** Types whose `url` points at a file we download and keep. */
const REHOSTABLE = new Set<AttachmentType>([
  "image",
  "video",
  "audio",
  "file",
  "sticker",
  "ig_reel",
  "reel",
  "ig_post",
  "story_mention",
  "story_reply",
]);

export function isRehostable(a: Pick<MessageAttachment, "type" | "url">): boolean {
  return !!a.url && REHOSTABLE.has(a.type);
}

/** The media family a re-hosted attachment is sniffed as (`inboundMedia`'s attachmentType hint). */
export function mediaHint(type: AttachmentType): "image" | "video" | "audio" | "file" {
  if (type === "audio") return "audio";
  if (type === "video" || type === "ig_reel" || type === "reel") return "video";
  if (type === "file") return "file";
  return "image";
}

// ─── Messenger / Instagram (Meta-direct webhooks) ─────────────────────────────

export interface MetaDmAttachment {
  type?: string;
  payload?: Record<string, unknown> | null;
  title?: string;
  url?: string;
}

export interface MetaDmMessage {
  mid?: string;
  text?: string;
  attachments?: MetaDmAttachment[];
  is_unsupported?: boolean;
  is_deleted?: boolean;
  sticker_id?: number | string;
  reply_to?: { mid?: string; story?: { id?: string; url?: string } };
  quick_reply?: { payload?: string };
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const httpUrl = (v: unknown): string | null => {
  const s = str(v);
  return s && /^https?:\/\//i.test(s) ? s : null;
};
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function blank(type: AttachmentType, raw: unknown): MessageAttachment {
  return { type, url: null, mediaId: null, mime: null, title: null, caption: null, link: null, thumbnail: null, raw };
}

/** A template card's visible title (generic / button / product / media templates). */
function templateTitle(p: Record<string, unknown>): string | null {
  const generic = obj(p.generic);
  const elements = Array.isArray(p.elements) ? p.elements : Array.isArray(generic.elements) ? generic.elements : [];
  const first = obj(elements[0]);
  return str(generic.title) ?? str(first.title) ?? str(p.text) ?? str(p.title) ?? null;
}

/** One Messenger / Instagram attachment → our shape. */
export function mapDmAttachment(a: MetaDmAttachment): MessageAttachment {
  const p = obj(a.payload);
  const kind = String(a.type ?? "").toLowerCase();
  const url = httpUrl(p.url) ?? httpUrl(a.url);
  const title = str(p.title) ?? str(a.title);
  switch (kind) {
    case "image": {
      // Messenger sends its stickers (the thumbs-up too) as images with a sticker_id.
      const sticker = p.sticker_id !== undefined && p.sticker_id !== null;
      return { ...blank(sticker ? "sticker" : "image", a), url };
    }
    case "animated_image":
    case "sticker":
      return { ...blank("sticker", a), url };
    case "video":
    case "audio":
    case "file":
      return { ...blank(kind, a), url, title };
    case "ig_reel":
    case "reel":
      return {
        ...blank(kind, a),
        url,
        title,
        caption: title,
        link: url,
        thumbnail: httpUrl(p.thumbnail_url),
      };
    case "ig_post":
      return { ...blank("ig_post", a), url, title, caption: title, link: url, thumbnail: url };
    case "story_mention":
      return { ...blank("story_mention", a), url, link: url };
    case "share":
      return { ...blank("share", a), url, title, link: url };
    case "template":
      return { ...blank("template", a), title: templateTitle(p), link: httpUrl(obj(obj(p.generic).default_action).url) };
    case "fallback":
      return { ...blank("fallback", a), url, title, link: url };
    case "location": {
      const c = obj(p.coordinates);
      const lat = typeof c.lat === "number" ? c.lat : null;
      const lng = typeof c.long === "number" ? c.long : null;
      const link = lat !== null && lng !== null ? `https://maps.google.com/?q=${lat},${lng}` : url;
      return { ...blank("fallback", a), title: title ?? "Location", link };
    }
    default:
      return { ...blank("unsupported", a), url, title };
  }
}

/** Short tag the body starts with, per type (English on purpose: the AI reads it; the inbox localizes). */
const TAG: Record<AttachmentType, string> = {
  image: "[image]",
  video: "[video]",
  audio: "[audio]",
  file: "[file]",
  sticker: "[sticker]",
  ig_post: "[post]",
  ig_reel: "[reel]",
  reel: "[reel]",
  story_mention: "[story_mention]",
  story_reply: "[story_reply]",
  share: "[share]",
  template: "[template]",
  fallback: "[share]",
  unsupported: "[unsupported]",
};

export const UNSUPPORTED_BODY =
  "[unsupported] Meta did not share this content (for example a private account's reel or a protected story) — open it in the app";

/** The body of a message with no text of its own, from its first attachment. */
export function attachmentBody(a: MessageAttachment | undefined): string {
  if (!a) return "[attachment]";
  if (a.type === "unsupported" && !a.url && !a.title) return UNSUPPORTED_BODY;
  const words = a.caption ?? a.title ?? (a.type === "share" || a.type === "fallback" ? a.link : null);
  return words ? `${TAG[a.type]} ${words}`.slice(0, 2000) : TAG[a.type];
}

/**
 * A Messenger / Instagram webhook `message` → attachments + body.
 * - `is_unsupported` (Instagram: content the API does not hand over) → one
 *   `unsupported` attachment with a readable body;
 * - `reply_to.story` → a `story_reply` attachment (the reply's own text stays the body);
 * - text, when present, is always the body.
 */
export function mapDmMessage(message: MetaDmMessage): { attachments: MessageAttachment[]; body: string } {
  const attachments = (message.attachments ?? []).map(mapDmAttachment);
  const story = message.reply_to?.story;
  if (story && (story.id || story.url)) {
    const url = httpUrl(story.url);
    attachments.push({ ...blank("story_reply", { reply_to: { story } }), url, link: url, title: str(story.id) });
  }
  if (message.is_unsupported && attachments.length === 0) {
    attachments.push(blank("unsupported", { is_unsupported: true }));
  }
  const text = str(message.text);
  if (text) return { attachments, body: text };
  if (message.is_unsupported) return { attachments, body: UNSUPPORTED_BODY };
  return { attachments, body: attachmentBody(attachments[0]) };
}

// ─── WhatsApp Cloud ───────────────────────────────────────────────────────────

export interface WaMediaRef {
  id?: string;
  mime_type?: string;
  caption?: string;
  filename?: string;
  animated?: boolean;
}

export const WA_MEDIA_TYPES = ["image", "video", "audio", "document", "sticker"] as const;
export type WaMediaType = (typeof WA_MEDIA_TYPES)[number];

export function isWaMediaType(t: string | undefined): t is WaMediaType {
  return !!t && (WA_MEDIA_TYPES as readonly string[]).includes(t);
}

/** A WhatsApp media message → one attachment (mediaId filled after the download). */
export function mapWaMedia(type: WaMediaType, ref: WaMediaRef): MessageAttachment {
  const t: AttachmentType = type === "document" ? "file" : type;
  return {
    ...blank(t, { type, [type]: ref }),
    mime: str(ref.mime_type),
    caption: str(ref.caption),
    title: str(ref.filename),
  };
}
