/**
 * respond.io parity (parity:meta): what the messaging-window badge and the
 * composer hint say. Mirrors backend/src/conversations/messaging-window.ts:
 * - WhatsApp: open 24 h after the customer's last message, then templates only;
 * - Messenger / Instagram: open 24 h, then HUMAN_AGENT (team members only)
 *   until 7 days, then closed until the customer writes again.
 */

export type WindowState = "open" | "human_agent" | "template_only" | "closed";

export interface MessagingWindow {
  state: WindowState;
  expiresAt: string | null;
  humanAgentUntil: string | null;
}

type Tx = (en: string, ar: string) => string;

export type BadgeTone = "ok" | "warn" | "bad" | "info";

export interface WindowBadgeView {
  tone: BadgeTone;
  /** Short badge text ("Window open · 5h 12m left"). */
  label: string;
  /** Composer hint, null when the composer works normally. */
  hint: string | null;
  /** True when the composer must not send free text (templates only / closed). */
  blocksFreeText: boolean;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Arabic count words (1, 2, 3–10, 11+). */
function arCount(n: number, one: string, two: string, few: string, many: string): string {
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${n} ${few}`;
  return `${n} ${many}`;
}

/** "3d 4h" / "5h 12m" / "8m" — and natural Arabic ("3 أيام و4 ساعات"). */
export function formatRemaining(ms: number, tx: Tx): string {
  const m = Math.max(0, Math.floor(ms / MIN));
  const d = Math.floor(m / (24 * 60));
  const h = Math.floor((m % (24 * 60)) / 60);
  const min = m % 60;
  const arD = (n: number) => arCount(n, "يوم", "يومان", "أيام", "يومًا");
  const arH = (n: number) => arCount(n, "ساعة", "ساعتان", "ساعات", "ساعة");
  const arM = (n: number) => arCount(n, "دقيقة", "دقيقتان", "دقائق", "دقيقة");
  if (d > 0) return tx(h ? `${d}d ${h}h` : `${d}d`, h ? `${arD(d)} و${arH(h)}` : arD(d));
  if (h > 0) return tx(min ? `${h}h ${min}m` : `${h}h`, min ? `${arH(h)} و${arM(min)}` : arH(h));
  return tx(`${min}m`, min ? arM(min) : "أقل من دقيقة");
}

function when(iso: string, tx: Tx): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleString(tx("en-GB", "ar"), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

const META_DM = new Set(["facebook", "messenger", "instagram"]);

/**
 * The badge and hint for a conversation's window; null when the channel has
 * no window (Telegram, web chat…) or no window was sent.
 */
export function windowBadge(
  window: MessagingWindow | null | undefined,
  channel: string,
  tx: Tx,
  now: Date = new Date(),
): WindowBadgeView | null {
  if (!window) return null;
  const ch = String(channel ?? "").toLowerCase();
  const left = (iso: string | null) => (iso ? Date.parse(iso) - now.getTime() : NaN);

  switch (window.state) {
    case "open": {
      if (!window.expiresAt) return null;
      const ms = left(window.expiresAt);
      return {
        tone: ms < 2 * HOUR ? "warn" : "ok",
        label: tx(`Window open · ${formatRemaining(ms, tx)} left`, `النافذة مفتوحة · باقي ${formatRemaining(ms, tx)}`),
        hint: null,
        blocksFreeText: false,
      };
    }
    case "human_agent": {
      const until = window.humanAgentUntil;
      const ms = left(until);
      return {
        tone: "warn",
        label: tx(`HUMAN_AGENT · ${formatRemaining(ms, tx)} left`, `رد الموظف فقط · باقي ${formatRemaining(ms, tx)}`),
        hint: until
          ? tx(
              `24h window closed — HUMAN_AGENT until ${when(until, tx)}: only a team member can reply; automations and the AI can't.`,
              `انتهت نافذة الـ24 ساعة — يمكن لموظف فقط الرد حتى ${when(until, tx)} (HUMAN_AGENT)؛ الأتمتة والذكاء الاصطناعي متوقفان.`,
            )
          : tx("24h window closed — only a team member can reply (HUMAN_AGENT).", "انتهت نافذة الـ24 ساعة — يمكن لموظف فقط الرد (HUMAN_AGENT)."),
        blocksFreeText: false,
      };
    }
    case "template_only":
      return {
        tone: "warn",
        label: tx("Templates only", "القوالب فقط"),
        hint: tx(
          "Only templates can be sent — the customer's 24-hour window is closed.",
          "يمكن إرسال القوالب فقط — انتهت نافذة الـ24 ساعة منذ آخر رسالة من العميل.",
        ),
        blocksFreeText: true,
      };
    case "closed":
      return {
        tone: "bad",
        label: tx("Window closed", "النافذة مغلقة"),
        hint: META_DM.has(ch)
          ? tx(
              "Closed: the customer must message first — Meta allows no reply more than 7 days after their last message.",
              "مغلقة: يجب أن يراسلك العميل أولًا — لا تسمح ميتا بالرد بعد مرور 7 أيام على آخر رسالة منه.",
            )
          : tx("Closed: the customer must message first.", "مغلقة: يجب أن يراسلك العميل أولًا."),
        blocksFreeText: true,
      };
    default:
      return null;
  }
}

/** How often the countdown should refresh (ms): every minute under a day, else every 10 minutes. */
export function refreshEvery(window: MessagingWindow | null | undefined, now: Date = new Date()): number | null {
  if (!window) return null;
  const target = window.state === "open" ? window.expiresAt : window.state === "human_agent" ? window.humanAgentUntil : null;
  if (!target) return null;
  return Date.parse(target) - now.getTime() < DAY ? MIN : 10 * MIN;
}
