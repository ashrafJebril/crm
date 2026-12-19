import type { Tx } from "@/lib/tx";

/**
 * respond.io parity: the conversation timeline's system lines (pure).
 *
 * `GET /conversations/:id/events` (oldest first) and the realtime
 * `conversation.event` push carry these rows; the inbox renders each one as a
 * small centered line between the messages ("Closed by Yara · Sales Inquiry",
 * "Lifecycle: New Lead → Customer", "Order recorded 25.000 JOD"…).
 *
 * Types mirror CONVERSATION_EVENT_TYPES in
 * backend/src/conversation-events/conversation-events.service.ts.
 */
export const TIMELINE_EVENT_TYPES = [
  "opened",
  "closed",
  "reopened",
  "snoozed",
  "unsnoozed",
  "assigned",
  "unassigned",
  "team_assigned",
  "lifecycle_changed",
  "workflow_started",
  "workflow_ended",
  "collaborator_added",
  "collaborator_removed",
  "ad_referral",
  "capi_sent",
  "capi_failed",
  "order_created",
  "blocked",
  "unblocked",
  "takeover",
  "ai_handback",
] as const;
export type TimelineEventType = (typeof TIMELINE_EVENT_TYPES)[number];

export interface ConversationEvent {
  id: string;
  conversationId: string;
  contactId: string | null;
  /** One of TIMELINE_EVENT_TYPES; an unknown (newer) type still renders. */
  type: string;
  actor: { type: string; id?: string | null };
  data: Record<string, unknown>;
  /** ISO time. */
  at: string;
}

/** Realtime event name (backend CONVERSATION_EVENT_REALTIME). */
export const CONVERSATION_EVENT_REALTIME = "conversation.event";
export const conversationEventsPath = (conversationId: string) =>
  `/conversations/${encodeURIComponent(conversationId)}/events`;

export interface TimelineFormatCtx {
  tx: Tx;
  /** A team member's display name, when known. */
  nameOf?: (userId: string) => string | null | undefined;
  /** A lifecycle stage's display name (localized workspace stage), when known. */
  stageName?: (key: string) => string | null | undefined;
  /** How a date-time reads (snooze end). Defaults to a short locale string. */
  formatDate?: (iso: string) => string;
  /** The AI agent's display name (default "AI agent"). */
  aiName?: string;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

const THREE_DECIMALS = new Set(["JOD", "KWD", "BHD", "OMR", "TND", "IQD", "LYD"]);
const ZERO_DECIMALS = new Set(["JPY", "KRW", "VND", "CLP", "ISK"]);

/** "25.000 JOD", "41.50 USD" (Latin digits, ISO code after the amount). */
export function formatMoney(value: unknown, currency: unknown): string | null {
  const n = num(value);
  if (n === null) return null;
  const cur = (str(currency) ?? "").toUpperCase();
  const digits = THREE_DECIMALS.has(cur) ? 3 : ZERO_DECIMALS.has(cur) ? 0 : 2;
  const amount = n.toFixed(digits);
  return cur ? `${amount} ${cur}` : amount;
}

function defaultDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Who did it, as a name; null when the system did it (no "by …"). */
export function actorName(e: Pick<ConversationEvent, "actor" | "data">, ctx: TimelineFormatCtx): string | null {
  const { tx } = ctx;
  const id = e.actor?.id ?? null;
  switch (e.actor?.type) {
    case "user":
      return (id && ctx.nameOf?.(id)) || tx("a teammate", "أحد أعضاء الفريق");
    case "ai":
      return ctx.aiName || tx("AI agent", "الوكيل الذكي");
    case "workflow": {
      const name = str(e.data?.workflowName);
      return name ? tx(`workflow ${name}`, `مسار الأتمتة ${name}`) : tx("a workflow", "مسار أتمتة");
    }
    case "api":
      return tx("the API", "واجهة البرمجة");
    case "contact":
      return tx("the contact", "جهة الاتصال");
    default:
      return null;
  }
}

/** One event as its timeline line. */
export function formatTimelineEvent(e: ConversationEvent, ctx: TimelineFormatCtx): string {
  const { tx } = ctx;
  const d = e.data ?? {};
  const actor = actorName(e, ctx);
  const by = (en: string, ar: string) => (actor ? tx(`${en} by ${actor}`, `${ar} بواسطة ${actor}`) : tx(en, ar));
  const ai = ctx.aiName || tx("AI agent", "الوكيل الذكي");
  const userNamed = (key = "userName", idKey = "userId") => {
    const id = str(d[idKey]);
    return str(d[key]) ?? (id ? ctx.nameOf?.(id) ?? null : null) ?? tx("a teammate", "أحد أعضاء الفريق");
  };
  const fmtDate = ctx.formatDate ?? defaultDate;

  switch (e.type as TimelineEventType) {
    case "opened":
      return by("Conversation opened", "فُتحت المحادثة");
    case "reopened":
      return by("Conversation reopened", "أُعيد فتح المحادثة");
    case "closed": {
      const cat = d.category && typeof d.category === "object" ? str((d.category as { name?: unknown }).name) : null;
      const base = actor ? tx(`Closed by ${actor}`, `أُغلقت بواسطة ${actor}`) : tx("Closed automatically", "أُغلقت تلقائيًا");
      return cat ? `${base} · ${cat}` : base;
    }
    case "snoozed": {
      const until = str(d.until);
      const when = until ? fmtDate(until) : null;
      return when ? by(`Snoozed until ${when}`, `أُجّلت حتى ${when}`) : by("Snoozed", "أُجّلت");
    }
    case "unsnoozed":
      if (d.reason === "inbound") return tx("Snooze ended — the contact wrote", "انتهى التأجيل — كتبت جهة الاتصال");
      if (e.actor?.type === "user") return by("Unsnoozed", "أُلغي التأجيل");
      return tx("Snooze ended", "انتهى التأجيل");
    case "assigned": {
      const target = d.ai === true ? ai : userNamed();
      return by(`Assigned to ${target}`, `أُسندت إلى ${target}`);
    }
    case "unassigned": {
      const from = str(d.userName) ?? (str(d.userId) ? ctx.nameOf?.(str(d.userId)!) ?? null : null);
      return from ? by(`Unassigned from ${from}`, `أُلغي إسنادها إلى ${from}`) : by("Unassigned", "أُلغي الإسناد");
    }
    case "team_assigned": {
      const team = str(d.teamName) ?? tx("a team", "فريق");
      return by(`Moved to team ${team}`, `نُقلت إلى فريق ${team}`);
    }
    case "lifecycle_changed": {
      const name = (key: unknown, fallback: unknown) => {
        const k = str(key);
        if (!k) return tx("None", "بدون");
        return ctx.stageName?.(k) || str(fallback) || k;
      };
      const line = tx(
        `Lifecycle: ${name(d.from, d.fromName)} → ${name(d.to, d.toName)}`,
        `المرحلة: ${name(d.from, d.fromName)} ← ${name(d.to, d.toName)}`,
      );
      return actor && e.actor?.type !== "workflow" ? `${line} · ${actor}` : line;
    }
    case "workflow_started": {
      const name = str(d.workflowName);
      return name ? tx(`Workflow started: ${name}`, `بدأ مسار الأتمتة: ${name}`) : tx("Workflow started", "بدأ مسار أتمتة");
    }
    case "workflow_ended": {
      const name = str(d.workflowName);
      const reason = str(d.endReason);
      const base = name ? tx(`Workflow ended: ${name}`, `انتهى مسار الأتمتة: ${name}`) : tx("Workflow ended", "انتهى مسار أتمتة");
      return reason ? `${base} (${reason})` : base;
    }
    case "collaborator_added": {
      const who = userNamed();
      return by(`${who} added as a collaborator`, `أُضيف ${who} كمتعاون`);
    }
    case "collaborator_removed": {
      const who = userNamed();
      return by(`${who} removed as a collaborator`, `أُزيل ${who} من المتعاونين`);
    }
    case "ad_referral": {
      const ad = str(d.adName) ?? str(d.headline) ?? str(d.campaignName);
      return ad ? tx(`Ad referral: ${ad}`, `إحالة من إعلان: ${ad}`) : tx("Ad referral", "إحالة من إعلان");
    }
    case "capi_sent":
    case "capi_failed": {
      const ev = str(d.eventName) ?? "Purchase";
      const money = formatMoney(d.value, d.currency);
      const base =
        e.type === "capi_sent"
          ? tx(`Meta Conversions API ${ev} sent`, `أُرسل حدث ${ev} إلى Meta Conversions API`)
          : tx(`Meta Conversions API ${ev} failed`, `فشل إرسال حدث ${ev} إلى Meta Conversions API`);
      return money ? `${base} · ${money}` : base;
    }
    case "order_created": {
      const money = formatMoney(d.value, d.currency);
      const base = money ? tx(`Order recorded ${money}`, `سُجّل طلب ${money}`) : tx("Order recorded", "سُجّل طلب");
      const ad = str(d.adName);
      const withAd = ad ? `${base} · ${tx(`ad: ${ad}`, `الإعلان: ${ad}`)}` : base;
      return actor && e.actor?.type === "user" ? `${withAd} · ${actor}` : withAd;
    }
    case "blocked":
      return by("Contact blocked", "حُظرت جهة الاتصال");
    case "unblocked":
      return by("Contact unblocked", "أُلغي حظر جهة الاتصال");
    case "takeover": {
      const who = userNamed();
      return tx(`${who} took over from ${ai}`, `تولّى ${who} المحادثة من ${ai}`);
    }
    case "ai_handback":
      return by(`Handed back to ${ai}`, `أُعيدت إلى ${ai}`);
    default: {
      const label = String(e.type ?? "").replace(/_/g, " ").trim() || tx("Event", "حدث");
      return label.charAt(0).toUpperCase() + label.slice(1);
    }
  }
}

/** A timeline row for mergeByTime (keyed by createdAt) — the event rides along. */
export interface TimelineEventItem {
  createdAt: string;
  timelineEvent: ConversationEvent;
}

export const toTimelineItems = (events: readonly ConversationEvent[]): TimelineEventItem[] =>
  events.filter((e) => !!e && typeof e.at === "string").map((e) => ({ createdAt: e.at, timelineEvent: e }));

export const isTimelineEventItem = (x: unknown): x is TimelineEventItem =>
  !!x && typeof x === "object" && "timelineEvent" in x;

/** Append a pushed event (deduped by id, kept oldest first). */
export function mergeEvent(list: readonly ConversationEvent[] | null | undefined, e: ConversationEvent): ConversationEvent[] {
  const cur = list ?? [];
  if (cur.some((x) => x.id === e.id)) return cur as ConversationEvent[];
  return [...cur, e].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
