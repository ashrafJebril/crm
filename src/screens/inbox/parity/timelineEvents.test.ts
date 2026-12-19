import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  TIMELINE_EVENT_TYPES,
  actorName,
  formatMoney,
  formatTimelineEvent,
  isTimelineEventItem,
  mergeEvent,
  toTimelineItems,
  type ConversationEvent,
  type TimelineFormatCtx,
} from "./timelineEvents";

const en = (e: string) => e;
const ar = (_e: string, a: string) => a;
const NAMES: Record<string, string> = { u1: "Yara", u2: "Roaa" };
const ctx: TimelineFormatCtx = {
  tx: en,
  nameOf: (id) => NAMES[id],
  formatDate: (iso) => `<${iso}>`,
};

const ev = (type: string, data: Record<string, unknown> = {}, actor: ConversationEvent["actor"] = { type: "user", id: "u1" }): ConversationEvent => ({
  id: `e-${type}`,
  conversationId: "c1",
  contactId: "k1",
  type,
  actor,
  data,
  at: "2026-12-01T10:00:00.000Z",
});

/** One realistic payload per backend event type (shapes from the record() call sites). */
const SAMPLES: Record<(typeof TIMELINE_EVENT_TYPES)[number], { e: ConversationEvent; expected: string }> = {
  opened: { e: ev("opened", { source: "contact" }, { type: "contact", id: "k1" }), expected: "Conversation opened by the contact" },
  closed: {
    e: ev("closed", { category: { id: "cat1", name: "Sales Inquiry", outcome: "won" }, summary: "ok", source: "user" }),
    expected: "Closed by Yara · Sales Inquiry",
  },
  reopened: { e: ev("reopened", { source: "user" }), expected: "Conversation reopened by Yara" },
  snoozed: { e: ev("snoozed", { until: "2026-12-02T09:00:00.000Z" }), expected: "Snoozed until <2026-12-02T09:00:00.000Z> by Yara" },
  unsnoozed: { e: ev("unsnoozed", { reason: "inbound" }, { type: "contact" }), expected: "Snooze ended — the contact wrote" },
  assigned: {
    e: ev("assigned", { userId: "u2", userName: "Roaa", teamId: null, mode: "manual" }, { type: "workflow", id: "w1" }),
    expected: "Assigned to Roaa by a workflow",
  },
  unassigned: { e: ev("unassigned", { userId: "u2", userName: "Roaa", teamId: null }), expected: "Unassigned from Roaa by Yara" },
  team_assigned: { e: ev("team_assigned", { teamId: "t1", teamName: "Sales", mode: "round_robin" }, { type: "system" }), expected: "Moved to team Sales" },
  lifecycle_changed: {
    e: ev("lifecycle_changed", { from: "lead", to: "customer", fromName: "New Lead", toName: "Customer" }),
    expected: "Lifecycle: New Lead → Customer · Yara",
  },
  workflow_started: {
    e: ev("workflow_started", { workflowId: "w1", workflowName: "Welcome" }, { type: "workflow", id: "w1" }),
    expected: "Workflow started: Welcome",
  },
  workflow_ended: {
    e: ev("workflow_ended", { workflowId: "w1", workflowName: "Welcome", endReason: "completed" }, { type: "workflow", id: "w1" }),
    expected: "Workflow ended: Welcome (completed)",
  },
  collaborator_added: { e: ev("collaborator_added", { userId: "u2", userName: "Roaa" }), expected: "Roaa added as a collaborator by Yara" },
  collaborator_removed: { e: ev("collaborator_removed", { userId: "u2", userName: null }), expected: "Roaa removed as a collaborator by Yara" },
  ad_referral: {
    e: ev("ad_referral", { adId: "a1", adName: "Winter promo", headline: "Save 20%", campaignName: "Q4" }, { type: "contact", id: "k1" }),
    expected: "Ad referral: Winter promo",
  },
  capi_sent: {
    e: ev("capi_sent", { eventName: "Purchase", value: 25, currency: "JOD", status: "sent", capiEventId: "x" }, { type: "system" }),
    expected: "Meta Conversions API Purchase sent · 25.000 JOD",
  },
  capi_failed: {
    e: ev("capi_failed", { eventName: "Purchase", value: null, currency: null, status: "failed" }, { type: "system" }),
    expected: "Meta Conversions API Purchase failed",
  },
  order_created: {
    e: ev("order_created", { orderId: "o1", value: 25, currency: "JOD", adName: null, status: "paid" }),
    expected: "Order recorded 25.000 JOD · Yara",
  },
  blocked: { e: ev("blocked", { cancelledRuns: 1 }), expected: "Contact blocked by Yara" },
  unblocked: { e: ev("unblocked", {}), expected: "Contact unblocked by Yara" },
  takeover: { e: ev("takeover", { userId: "u1", userName: "Yara", previousUserId: null, mode: "takeover" }), expected: "Yara took over from AI agent" },
  ai_handback: {
    e: ev("ai_handback", { userId: null, userName: null, ai: true, mode: "ai" }),
    expected: "Handed back to AI agent by Yara",
  },
};

describe("timeline event types", () => {
  it("match the backend CONVERSATION_EVENT_TYPES exactly", () => {
    const src = readFileSync(
      join(__dirname, "../../../../backend/src/conversation-events/conversation-events.service.ts"),
      "utf8",
    );
    const block = /CONVERSATION_EVENT_TYPES = \[([\s\S]*?)\] as const/.exec(src)?.[1] ?? "";
    const backend = [...block.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(backend.length).toBeGreaterThan(0);
    expect([...TIMELINE_EVENT_TYPES]).toEqual(backend);
  });

  it("has a sample for every type", () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...TIMELINE_EVENT_TYPES].sort());
  });
});

describe("formatTimelineEvent", () => {
  for (const type of TIMELINE_EVENT_TYPES) {
    it(`formats ${type}`, () => {
      const { e, expected } = SAMPLES[type];
      expect(formatTimelineEvent(e, ctx)).toBe(expected);
    });
    it(`formats ${type} in Arabic without English leftovers from the template`, () => {
      const line = formatTimelineEvent(SAMPLES[type].e, { ...ctx, tx: ar });
      expect(line.length).toBeGreaterThan(0);
      expect(line).not.toMatch(/\b(by|Closed|Assigned|Snoozed|Lifecycle|Order recorded|Contact)\b/);
    });
  }

  it("closes without an actor as automatic, without a category plainly", () => {
    expect(formatTimelineEvent(ev("closed", { category: null }, { type: "system" }), ctx)).toBe("Closed automatically");
  });

  it("uses the AI name for an AI assignment", () => {
    expect(formatTimelineEvent(ev("assigned", { ai: true, userId: null }, { type: "user", id: "u1" }), { ...ctx, aiName: "Kewy" })).toBe(
      "Assigned to Kewy by Yara",
    );
  });

  it("names a user from the team when the payload has no name", () => {
    expect(formatTimelineEvent(ev("assigned", { userId: "u2", userName: null }, { type: "system" }), ctx)).toBe("Assigned to Roaa");
  });

  it("falls back to a neutral actor for an unknown user", () => {
    expect(formatTimelineEvent(ev("blocked", {}, { type: "user", id: "gone" }), ctx)).toBe("Contact blocked by a teammate");
  });

  it("prefers the workspace stage name for lifecycle keys", () => {
    const line = formatTimelineEvent(ev("lifecycle_changed", { from: null, to: "hot_lead", toName: "Hot Lead" }, { type: "system" }), {
      ...ctx,
      stageName: (k) => (k === "hot_lead" ? "🔥 Hot Lead" : null),
    });
    expect(line).toBe("Lifecycle: None → 🔥 Hot Lead");
  });

  it("unsnoozed by a user / by the timer", () => {
    expect(formatTimelineEvent(ev("unsnoozed", { reason: "user" }), ctx)).toBe("Unsnoozed by Yara");
    expect(formatTimelineEvent(ev("unsnoozed", { reason: "timer" }, { type: "system" }), ctx)).toBe("Snooze ended");
  });

  it("order with an ad", () => {
    expect(formatTimelineEvent(ev("order_created", { value: "41.5", currency: "usd", adName: "Reel" }, { type: "api" }), ctx)).toBe(
      "Order recorded 41.50 USD · ad: Reel",
    );
  });

  it("renders an unknown type readably", () => {
    expect(formatTimelineEvent(ev("sla_breached"), ctx)).toBe("Sla breached");
  });

  it("survives a missing data object", () => {
    const e = { ...ev("snoozed"), data: undefined as unknown as Record<string, unknown> };
    expect(formatTimelineEvent(e, ctx)).toBe("Snoozed by Yara");
  });
});

describe("helpers", () => {
  it("formatMoney", () => {
    expect(formatMoney(25, "JOD")).toBe("25.000 JOD");
    expect(formatMoney(1000, "JPY")).toBe("1000 JPY");
    expect(formatMoney("x", "USD")).toBeNull();
    expect(formatMoney(3, null)).toBe("3.00");
  });

  it("actorName", () => {
    expect(actorName(ev("x", {}, { type: "system" }), ctx)).toBeNull();
    expect(actorName(ev("x", { workflowName: "Nurture" }, { type: "workflow", id: "w" }), ctx)).toBe("workflow Nurture");
    expect(actorName(ev("x", {}, { type: "ai" }), ctx)).toBe("AI agent");
  });

  it("toTimelineItems / isTimelineEventItem", () => {
    const items = toTimelineItems([SAMPLES.closed.e]);
    expect(items[0]!.createdAt).toBe(SAMPLES.closed.e.at);
    expect(isTimelineEventItem(items[0])).toBe(true);
    expect(isTimelineEventItem({ createdAt: "x", from: "them" })).toBe(false);
  });

  it("mergeEvent dedupes and keeps time order", () => {
    const a = { ...ev("opened"), id: "a", at: "2026-12-01T10:00:00Z" };
    const b = { ...ev("closed"), id: "b", at: "2026-12-01T09:00:00Z" };
    const once = mergeEvent([a], b);
    expect(once.map((x) => x.id)).toEqual(["b", "a"]);
    expect(mergeEvent(once, b)).toBe(once);
    expect(mergeEvent(null, a)).toEqual([a]);
  });
});
