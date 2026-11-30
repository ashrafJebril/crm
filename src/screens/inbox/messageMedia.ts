/**
 * Media-only messages are stored with a placeholder body ("[video]",
 * "[image]", …) next to the saved attachment. The placeholder is noise when
 * the media renders, and cryptic when the media could not be saved.
 *
 * Three kinds never carry a file we can show, or only sometimes do:
 * - "template": an Instagram/Messenger card that reached us with no content
 *   (Instagram's own contact card after a phone number arrives as
 *   `elements: []`), or one stored before cards were read. There is nothing
 *   to draw, so the bubble says what it was. A card that does carry content
 *   is stored as text with button lines: see `bodySegments`.
 * - "ephemeral": view-once media, which the platform never hands over.
 * - "share": a shared post or reel; shown as media when its file saved.
 */
export type PlaceholderKind =
  | "image" | "video" | "audio" | "file" | "attachment"
  | "template" | "ephemeral" | "share";

const PLACEHOLDER = /^\[(image|video|audio|file|attachment|document|sticker|template|ephemeral|share)\]$/i;
/** Providers name some kinds differently: a "document" is a file, a "sticker" an image. */
const ALIAS: Record<string, PlaceholderKind> = { document: "file", sticker: "image" };

export function placeholderKind(body: string | null | undefined): PlaceholderKind | null {
  const m = PLACEHOLDER.exec(String(body ?? "").trim());
  if (!m) return null;
  const k = m[1].toLowerCase();
  return ALIAS[k] ?? (k as PlaceholderKind);
}

type Tx = (en: string, ar: string) => string;

/**
 * What the bubble shows as text:
 * - `{ text }` for an ordinary body (or a placeholder of an unknown kind),
 * - `{ text: "" }` when the attachment renders in its place,
 * - `{ missing }` when there is nothing to show (media that never saved, or a
 *   card / view-once message the provider does not hand over): an honest label.
 */
export function messageBodyView(
  body: string,
  hasAttach: boolean,
  tx: Tx,
): { text: string; missing?: string } {
  const kind = placeholderKind(body);
  if (!kind) return { text: body };
  if (hasAttach) return { text: "" };
  const missing: Record<PlaceholderKind, string> = {
    video: tx("🎬 Video couldn't be loaded — view it in the app it came from", "🎬 تعذّر تحميل الفيديو — اعرضه في التطبيق الذي أُرسل منه"),
    image: tx("🖼️ Image couldn't be loaded — view it in the app it came from", "🖼️ تعذّر تحميل الصورة — اعرضها في التطبيق الذي أُرسلت منه"),
    audio: tx("🎙️ Voice message couldn't be loaded — listen in the app it came from", "🎙️ تعذّر تحميل الرسالة الصوتية — استمع إليها في التطبيق الذي أُرسلت منه"),
    file: tx("📎 File couldn't be loaded — open it in the app it came from", "📎 تعذّر تحميل الملف — افتحه في التطبيق الذي أُرسل منه"),
    attachment: tx("📎 Attachment couldn't be loaded — open it in the app it came from", "📎 تعذّر تحميل المرفق — افتحه في التطبيق الذي أُرسل منه"),
    template: tx("🧩 Interactive card (buttons or a link) — its content isn't available here; view it in the app it came from", "🧩 بطاقة تفاعلية (أزرار أو رابط) — محتواها غير متاح هنا؛ اعرضها في التطبيق الذي أُرسلت منه"),
    ephemeral: tx("👁️ View-once photo or video — it can only be seen in the app it came from", "👁️ صورة أو فيديو يُعرض مرة واحدة — لا يمكن مشاهدته إلا في التطبيق الذي أُرسل منه"),
    share: tx("🔗 Shared post couldn't be loaded — view it in the app it came from", "🔗 تعذّر تحميل المنشور المُشارَك — اعرضه في التطبيق الذي أُرسل منه"),
  };
  return { text: "", missing: missing[kind] };
}

/** One part of a card's body: its words, or one of its buttons. */
export type BodySegment =
  | { kind: "text"; text: string }
  | { kind: "button"; label: string; url: string | null };

// The backend renders a card's buttons as lines with these prefixes
// (backend/src/integrations/zernio-cards.ts: CARD_BUTTON, CARD_LINK).
const CARD_BUTTON = "🔘 ";
const CARD_LINK = "🔗 ";
const LINK_LINE = /^(?:(.*)\s)?(https?:\/\/\S+)$/i;

/**
 * A stored card split into words and buttons, in order; null for a body with
 * no button line, which is drawn as plain text.
 */
export function bodySegments(body: string | null | undefined): BodySegment[] | null {
  const lines = String(body ?? "").split(/\r?\n/);
  if (!lines.some((l) => l.startsWith(CARD_BUTTON) || l.startsWith(CARD_LINK))) return null;
  const out: BodySegment[] = [];
  let text: string[] = [];
  const flush = () => {
    const joined = text.join("\n").trim();
    if (joined) out.push({ kind: "text", text: joined });
    text = [];
  };
  for (const line of lines) {
    if (line.startsWith(CARD_BUTTON)) {
      flush();
      out.push({ kind: "button", label: line.slice(CARD_BUTTON.length).trim(), url: null });
    } else if (line.startsWith(CARD_LINK)) {
      flush();
      const rest = line.slice(CARD_LINK.length).trim();
      const m = LINK_LINE.exec(rest);
      out.push(m ? { kind: "button", label: (m[1] ?? "").trim() || m[2], url: m[2] } : { kind: "button", label: rest, url: null });
    } else {
      text.push(line);
    }
  }
  flush();
  return out;
}

/**
 * The one-line preview in a conversation list. A stored placeholder is named
 * ("Photo", "Interactive card") instead of shown raw as "[image]" or
 * "[template]"; any other text is returned unchanged.
 */
export function previewLabel(preview: string | null | undefined, tx: Tx): string {
  const text = preview ?? "";
  const kind = placeholderKind(text);
  if (!kind) return text;
  const label: Record<PlaceholderKind, string> = {
    image: tx("📷 Photo", "📷 صورة"),
    video: tx("🎬 Video", "🎬 فيديو"),
    audio: tx("🎙️ Voice message", "🎙️ رسالة صوتية"),
    file: tx("📎 File", "📎 ملف"),
    attachment: tx("📎 Attachment", "📎 مرفق"),
    template: tx("🧩 Interactive card", "🧩 بطاقة تفاعلية"),
    ephemeral: tx("👁️ View-once media", "👁️ وسائط تُعرض مرة واحدة"),
    share: tx("🔗 Shared post", "🔗 منشور مُشارَك"),
  };
  return label[kind];
}


/** How a fetched attachment blob is shown: played, listened to, opened as a file, or as an image. */
export type AttachmentView = "image" | "video" | "audio" | "file";

export function attachmentView(type: string | null | undefined): AttachmentView {
  const t = String(type ?? "").toLowerCase();
  if (t.startsWith("video/")) return "video";
  if (t.startsWith("audio/")) return "audio";
  if (t.startsWith("image/")) return "image";
  return "file";
}

/** A short name for a file chip: "PDF", "Word", … */
export function fileLabel(type: string | null | undefined, tx: Tx): string {
  const t = String(type ?? "").toLowerCase();
  if (t === "application/pdf") return "PDF";
  if (t.includes("wordprocessingml")) return "Word";
  if (t.includes("spreadsheetml")) return "Excel";
  if (t.includes("presentationml")) return "PowerPoint";
  return tx("File", "ملف");
}

/** PDFs open in the browser's own viewer; other files download. */
export function opensInBrowser(type: string | null | undefined): boolean {
  return String(type ?? "").toLowerCase() === "application/pdf";
}
