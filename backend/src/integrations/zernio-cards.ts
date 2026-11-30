/**
 * Instagram / Messenger cards ("template" attachments) and the button taps
 * that answer them: what a ManyChat-style automation sends.
 *
 * Shapes dumped live on 2026-11-30 from
 * GET /inbox/conversations/{id}/messages (Zernio's docs describe neither):
 *
 *   card: { message: "", direction: "incoming", attachments: [{ type: "template",
 *     payload: { generic: { elements: [{ title, buttons: [
 *       { type: "postback", title, payload } | { type: "open_url", title, url } ] }] } } }] }
 *   tap:  { message: "<button title>", direction: "incoming",
 *     metadata: { postbackTitle, postbackPayload } }
 *
 * Two things follow:
 * - A card has no `message` text, so it used to be stored as "[template]".
 *   Its words and buttons are rendered into the body instead (`cardText`).
 * - Zernio files a tap as "incoming" from the other account even when OUR
 *   account tapped a button on THEIR card. Only the receiver of a card can tap
 *   it, so a tap belongs to the side that did not send the card.
 *
 * Some cards arrive with `elements: []` (Instagram's own contact card after a
 * phone number, `noRenderableContent: true`): those have nothing to render and
 * keep the "[template]" placeholder, which the inbox labels.
 */

/** Line prefixes of a rendered card. The inbox draws these lines as buttons. */
export const CARD_BUTTON = "🔘 ";
export const CARD_LINK = "🔗 ";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null;
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export interface CardButton {
  title: string;
  url: string | null;
  payload: string | null;
}
export interface CardElement {
  text: string;
  buttons: CardButton[];
}
export interface CardAttachmentLike {
  type?: string;
  payload?: unknown;
}

/** The elements of a template attachment; [] for anything else or an empty card. */
export function cardElements(attachment: CardAttachmentLike | null | undefined): CardElement[] {
  if (!attachment || attachment.type !== "template") return [];
  const payload = obj(attachment.payload);
  const raw = obj(payload?.generic)?.elements ?? payload?.elements;
  if (!Array.isArray(raw)) return [];
  const out: CardElement[] = [];
  for (const el of raw) {
    const e = obj(el);
    if (!e) continue;
    const text = [str(e.title), str(e.subtitle)].filter(Boolean).join("\n");
    const buttons: CardButton[] = [];
    for (const b of Array.isArray(e.buttons) ? e.buttons : []) {
      const btn = obj(b);
      if (!btn) continue;
      const title = str(btn.title);
      const url = /^https?:\/\//i.test(str(btn.url)) ? str(btn.url) : null;
      const payload = str(btn.payload) || null;
      if (title || url) buttons.push({ title, url, payload });
    }
    if (text || buttons.length) out.push({ text, buttons });
  }
  return out;
}

export function cardButtonLine(title: string): string {
  return `${CARD_BUTTON}${title.trim()}`;
}

/**
 * A card as message text: its words, then one line per button. "" when the
 * attachment is not a card or the card is empty.
 */
export function cardText(attachment: CardAttachmentLike | null | undefined): string {
  return cardElements(attachment)
    .map((el) =>
      [
        el.text,
        ...el.buttons.map((b) =>
          b.url ? `${CARD_LINK}${[b.title, b.url].filter(Boolean).join(" ")}` : cardButtonLine(b.title),
        ),
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n");
}

/** True when a rendered card body offers a button with exactly this title. */
export function hasButtonLine(body: string | null | undefined, title: string): boolean {
  const line = cardButtonLine(title);
  return String(body ?? "")
    .split(/\r?\n/)
    .some((l) => l.trim() === line);
}

export interface Tap {
  title: string | null;
  payload: string | null;
}

/**
 * The button tap a message's metadata describes, or null. Takes every place
 * the metadata may sit: REST puts it on the message, the webhook documents it
 * at the event root.
 */
export function tapOf(...metadata: unknown[]): Tap | null {
  for (const m of metadata) {
    const meta = obj(m);
    if (!meta) continue;
    const payload = str(meta.postbackPayload) || str(meta.buttonPayload) || str(meta.quickReplyPayload) || null;
    const title = str(meta.postbackTitle) || null;
    if (payload || title) return { title, payload };
  }
  return null;
}

export interface CardMessageLike {
  direction?: string;
  attachments?: CardAttachmentLike[];
  metadata?: unknown;
}

/**
 * Who sent each button, over one thread's messages: "p:<payload>" and
 * "t:<title>" map to the card's direction ("incoming" = the other account).
 */
export function cardSenders(messages: CardMessageLike[]): Map<string, "incoming" | "outgoing"> {
  const out = new Map<string, "incoming" | "outgoing">();
  for (const m of messages) {
    const dir = m.direction === "incoming" ? "incoming" : "outgoing";
    for (const el of cardElements(m.attachments?.[0])) {
      for (const b of el.buttons) {
        if (b.payload) out.set(`p:${b.payload}`, dir);
        if (b.title) out.set(`t:${b.title}`, dir);
      }
    }
  }
  return out;
}

/**
 * True when this message is a tap on a button of a card THEY sent: the tap is
 * ours, whatever direction Zernio gave it.
 */
export function tappedTheirCard(
  message: CardMessageLike,
  senders: Map<string, "incoming" | "outgoing">,
): boolean {
  const tap = tapOf(message.metadata);
  if (!tap) return false;
  const sender =
    (tap.payload ? senders.get(`p:${tap.payload}`) : undefined) ??
    (tap.title ? senders.get(`t:${tap.title}`) : undefined);
  return sender === "incoming";
}
