import type { Lang, Message } from "@/lib/types";
import type { Tx } from "@/lib/tx";
import { messageBodyView, placeholderKind, type PlaceholderKind } from "@/screens/inbox/messageMedia";
import { BP } from "@/styles/breakpoints";

/**
 * Where a ticket's linked conversation shows:
 * - `side`: a pane beside the ticket drawer, so the messages and the ticket
 *   fields are in view together (the Pipeline drawer on a wide screen);
 * - `tab`: a "Conversation" tab inside the ticket (narrow screens, and the
 *   record sheet, which has one fixed column);
 * - `none`: no linked conversation, or the viewer may not read conversations.
 */
export type ConversationPlacement = "side" | "tab" | "none";

export function conversationPlacement(o: {
  conversationId: string | null | undefined;
  canView: boolean;
  /** Inside the record sheet rather than the Pipeline drawer. */
  embedded: boolean;
  /** Viewport width in px. */
  width: number;
}): ConversationPlacement {
  if (!o.conversationId || !o.canView) return "none";
  return !o.embedded && o.width >= BP.lg ? "side" : "tab";
}

export type Sender = "customer" | "ai" | "aiDraft" | "team";

/** Who spoke. An AI draft that was logged but never delivered is its own
 *  kind: showing it as sent would put words in the customer's chat that
 *  they never received. */
export function senderOf(m: Pick<Message, "from" | "agent">): Sender {
  if (m.from === "them") return "customer";
  if (m.from === "ai") return m.agent?.includes("shadow") ? "aiDraft" : "ai";
  return "team";
}

export function senderLabel(s: Sender, tx: Tx): string {
  switch (s) {
    case "customer":
      return tx("Customer", "العميل");
    case "ai":
      return tx("AI", "الذكاء الاصطناعي");
    case "aiDraft":
      return tx("AI (draft — not sent)", "الذكاء الاصطناعي (مسودة — لم تُرسل)");
    case "team":
      return tx("Team", "الفريق");
  }
}

const CHIP: Record<PlaceholderKind, [en: string, ar: string]> = {
  image: ["Photo", "صورة"],
  video: ["Video", "فيديو"],
  audio: ["Voice message", "رسالة صوتية"],
  file: ["File", "ملف"],
  attachment: ["Attachment", "مرفق"],
  template: ["Interactive card", "بطاقة تفاعلية"],
  ephemeral: ["View-once media", "وسائط تُعرض مرة واحدة"],
  share: ["Shared post", "منشور مُشارَك"],
};

/**
 * What one bubble says. Media is named by a chip, not drawn: this pane is
 * for reading the exchange, and the inbox is one click away for the media
 * itself.
 * - `text`: the message's words ("" for a media-only message);
 * - `chip`: the attachment's kind, when there is one;
 * - `note`: an honest label when there is nothing to show (media that never
 *   saved, or a sticker/poll the provider could not carry).
 */
export function bubbleView(m: Pick<Message, "body" | "attach">, tx: Tx): { text: string; chip: string | null; note: string | null } {
  const body = m.body ?? "";
  const hasAttach = Boolean(m.attach);
  if (!hasAttach && /^•+$/.test(body.trim())) {
    return { text: "", chip: null, note: tx("Unsupported message (sticker, poll, or similar)", "رسالة غير مدعومة (ملصق أو استفتاء أو نحوه)") };
  }
  const view = messageBodyView(body, hasAttach, tx);
  const chip = hasAttach ? tx(...CHIP[placeholderKind(body) ?? "attachment"]) : null;
  return { text: view.text, chip, note: view.missing ?? null };
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "Today", "Yesterday" or a short date, by the viewer's own calendar day
 *  (the inbox thread's rule). "" for a missing or unreadable timestamp. */
export function dayLabel(iso: string | undefined, lang: Lang, tx: Tx, now: Date): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const diff = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (diff === 0) return tx("Today", "اليوم");
  if (diff === 1) return tx("Yesterday", "أمس");
  return d.toLocaleDateString(lang === "ar" ? "ar-u-nu-latn" : undefined, { weekday: "short", day: "numeric", month: "short" });
}

/** The clock time from `createdAt` in the viewer's timezone; the stored `t`
 *  only for rows without a timestamp (it is inconsistent across ingestion
 *  eras, as the inbox found). */
export function timeLabel(m: Pick<Message, "createdAt" | "t">): string {
  const d = m.createdAt ? new Date(m.createdAt) : null;
  if (!d || Number.isNaN(d.getTime())) return m.t ?? "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** True for the first message of each day: a day separator goes above it. */
export function startsDay(messages: Pick<Message, "createdAt">[], i: number, label: (iso: string | undefined) => string): boolean {
  const mine = label(messages[i]?.createdAt);
  if (!mine) return false;
  return i === 0 || label(messages[i - 1]?.createdAt) !== mine;
}
