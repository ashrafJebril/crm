import { BadRequestException, NotFoundException } from "@nestjs/common";
import { WORKFLOW_TRIGGER_EVENT } from "../workflows/workflow-events";
import { ConversationStateService, autoCloseEligible, closeActor } from "./conversation-state.service";

const T0 = new Date("2026-12-19T10:00:00Z");

const conv = (over: Record<string, unknown> = {}) => ({
  id: "c1",
  workspaceId: "ws1",
  contactId: "k1",
  channel: "whatsapp",
  channelId: "ch1",
  status: "human",
  closedAt: null,
  snoozedUntil: null,
  openedAt: null,
  adSourceId: null,
  resolutionSummary: null,
  resolutionSentiment: null,
  updatedAt: T0,
  contact: { id: "k1", name: "Sara", phone: "+962", email: null, lifecycle: "hot_lead", blockedAt: null },
  ...over,
});

function build(opts: { row?: Record<string, unknown> | null; mode?: string; category?: unknown; lifecycle?: unknown; count?: number } = {}) {
  const prisma = {
    conversation: {
      findFirst: jest.fn().mockResolvedValue(opts.row === undefined ? conv() : opts.row),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: opts.count ?? 1 }),
    },
    workspace: {
      findUnique: jest.fn().mockResolvedValue({ closingNoteMode: opts.mode ?? "off" }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    closingCategory: { findFirst: jest.fn().mockResolvedValue(opts.category ?? null) },
  };
  const timeline = { record: jest.fn().mockResolvedValue({ id: "e" }) };
  const events = { emit: jest.fn() };
  const realtime = { emitToWorkspace: jest.fn() };
  const svc = new ConversationStateService(
    prisma as never,
    timeline as never,
    events as never,
    realtime as never,
    opts.lifecycle as never,
  );
  const triggers = () => events.emit.mock.calls.filter((c) => c[0] === WORKFLOW_TRIGGER_EVENT).map((c) => c[1]);
  const writes = () => prisma.conversation.updateMany.mock.calls.map((c) => c[0]);
  const eventTypes = () => timeline.record.mock.calls.map((c) => c[0].type);
  return { prisma, timeline, events, realtime, svc, triggers, writes, eventTypes };
}

const CAT = { id: "cat1", name: "Converted", outcome: "won", lostStageKey: null };
const LOST = { id: "cat2", name: "Not interested", outcome: "lost", lostStageKey: "churned" };

describe("ConversationStateService.close", () => {
  it("closes with category + summary, records the event and fires conversation_closed", async () => {
    const t = build({ category: CAT, row: conv({ resolutionSentiment: "positive" }) });
    await t.svc.close("ws1", "c1", { source: "user", actorId: "u1", categoryId: "cat1", summary: " bought 2 tyres " });
    const w = t.writes()[0];
    expect(w.where).toEqual({ id: "c1", workspaceId: "ws1", status: { not: "closed" } });
    expect(w.data).toMatchObject({
      status: "closed",
      closedBySource: "user",
      closedById: "u1",
      closingCategoryId: "cat1",
      closingSummary: "bought 2 tyres",
      snoozedUntil: null,
      version: { increment: 1 },
      updatedAt: T0,
    });
    expect(w.data.closedAt).toBeInstanceOf(Date);
    expect(t.timeline.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "closed",
        actor: { type: "user", id: "u1" },
        data: { category: { id: "cat1", name: "Converted", outcome: "won" }, summary: "bought 2 tyres", source: "user" },
      }),
    );
    expect(t.triggers()).toEqual([
      {
        workspaceId: "ws1",
        triggerType: "conversation_closed",
        payload: expect.objectContaining({
          contact: expect.objectContaining({ id: "k1", name: "Sara" }),
          conversation: { id: "c1", channel: "whatsapp", channelId: "ch1" },
          source: "user",
          category: "Converted",
          summary: "bought 2 tyres",
          sentiment: "positive",
        }),
      },
    ]);
    expect(t.realtime.emitToWorkspace).toHaveBeenCalledWith("ws1", "inbox.activity", expect.objectContaining({ conversationId: "c1" }));
  });

  it("matches the category by name case-insensitively among active ones", async () => {
    const t = build({ category: CAT });
    await t.svc.close("ws1", "c1", { source: "workflow", actorId: "wf1", categoryName: "converted" });
    expect(t.prisma.closingCategory.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: "ws1", archivedAt: null, name: { equals: "converted", mode: "insensitive" } } }),
    );
    expect(t.timeline.record.mock.calls[0][0].actor).toEqual({ type: "workflow", id: "wf1" });
  });

  it("falls back to the AI resolution summary when no summary is given", async () => {
    const t = build({ row: conv({ resolutionSummary: "Customer got the price" }) });
    await t.svc.close("ws1", "c1", { source: "ai" });
    expect(t.writes()[0].data.closingSummary).toBe("Customer got the price");
  });

  it("an unknown category is 400 for a user, ignored for a workflow", async () => {
    const t = build();
    await expect(t.svc.close("ws1", "c1", { source: "user", categoryId: "nope" })).rejects.toBeInstanceOf(BadRequestException);
    expect(t.prisma.conversation.updateMany).not.toHaveBeenCalled();
    const w = build();
    await w.svc.close("ws1", "c1", { source: "workflow", categoryName: "gone" });
    expect(w.writes()[0].data.closingCategoryId).toBeNull();
  });

  describe("closingNoteMode (user only)", () => {
    it.each([
      ["category_required", {}, "closing.category_required"],
      ["all_required", { categoryId: "cat1" }, "closing.summary_required"],
      ["all_required", { summary: "x" }, "closing.category_required"],
    ])("%s rejects %j", async (mode, extra, code) => {
      const t = build({ mode, category: (extra as { categoryId?: string }).categoryId ? CAT : null });
      const err = await t.svc.close("ws1", "c1", { source: "user", ...extra }).catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({ code });
      expect(t.prisma.conversation.updateMany).not.toHaveBeenCalled();
    });

    it("all_required passes with both; optional and off pass with nothing", async () => {
      const a = build({ mode: "all_required", category: CAT });
      await a.svc.close("ws1", "c1", { source: "user", categoryId: "cat1", summary: "done" });
      expect(a.prisma.conversation.updateMany).toHaveBeenCalled();
      for (const mode of ["optional", "off"]) {
        const t = build({ mode });
        await t.svc.close("ws1", "c1", { source: "user" });
        expect(t.prisma.conversation.updateMany).toHaveBeenCalled();
      }
    });

    it("is not enforced for automations (workflow, ai, auto_close)", async () => {
      for (const source of ["workflow", "ai", "auto_close"] as const) {
        const t = build({ mode: "all_required" });
        await t.svc.close("ws1", "c1", { source });
        expect(t.prisma.conversation.updateMany).toHaveBeenCalled();
        expect(t.prisma.workspace.findUnique).not.toHaveBeenCalled();
      }
    });
  });

  describe("lost stage", () => {
    const lifecycle = (stages: unknown[]) => ({
      listStages: jest.fn().mockResolvedValue(stages),
      setContactLifecycle: jest.fn().mockResolvedValue({ changed: true, from: "hot_lead", to: "churned" }),
    });
    const STAGES = [
      { key: "lead", isWon: false },
      { key: "hot_lead", isWon: false },
      { key: "customer", isWon: true },
      { key: "churned", isWon: false },
    ];

    it("moves the contact to the category's lost stage", async () => {
      const lc = lifecycle(STAGES);
      const t = build({ category: LOST, lifecycle: lc });
      await t.svc.close("ws1", "c1", { source: "user", actorId: "u1", categoryId: "cat2" });
      expect(lc.setContactLifecycle).toHaveBeenCalledWith("ws1", "k1", "churned", { type: "user", id: "u1" }, { conversationId: "c1" });
    });

    it("never moves a won customer", async () => {
      const lc = lifecycle(STAGES);
      const t = build({ category: LOST, lifecycle: lc, row: conv({ contact: { ...conv().contact, lifecycle: "customer" } }) });
      await t.svc.close("ws1", "c1", { source: "user", categoryId: "cat2" });
      expect(lc.setContactLifecycle).not.toHaveBeenCalled();
    });

    it("a lifecycle failure never fails the close; absent lifecycle service is a no-op", async () => {
      const lc = lifecycle(STAGES);
      lc.setContactLifecycle.mockRejectedValue(new Error("boom"));
      const t = build({ category: LOST, lifecycle: lc });
      await expect(t.svc.close("ws1", "c1", { source: "user", categoryId: "cat2" })).resolves.toBeUndefined();
      expect(t.triggers()).toHaveLength(1);
      const none = build({ category: LOST });
      await expect(none.svc.close("ws1", "c1", { source: "user", categoryId: "cat2" })).resolves.toBeUndefined();
    });
  });

  it("a lost claim (already closed / concurrent close) records and fires nothing", async () => {
    const t = build({ count: 0 });
    const res = await t.svc.closeConversation("ws1", "c1", { source: "user" });
    expect(res).toEqual({ changed: false });
    expect(t.timeline.record).not.toHaveBeenCalled();
    expect(t.triggers()).toEqual([]);
  });

  it("asStatus resolved closes into resolved; guard is ANDed into the claim", async () => {
    const t = build();
    await t.svc.close("ws1", "c1", { source: "auto_close", asStatus: "resolved", guard: { snoozedUntil: null } });
    expect(t.writes()[0].where).toEqual({ id: "c1", workspaceId: "ws1", status: { not: "resolved" }, snoozedUntil: null });
    expect(t.writes()[0].data.status).toBe("resolved");
    expect(t.timeline.record.mock.calls[0][0].actor).toEqual({ type: "system", id: null });
  });

  it("404 for a conversation outside the workspace", async () => {
    const t = build({ row: null });
    await expect(t.svc.close("ws1", "nope", { source: "user" })).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe("ConversationStateService.open", () => {
  it("reopens a closed conversation: clears closing fields, records reopened, fires conversation_opened", async () => {
    const t = build({ row: conv({ status: "closed", closedAt: T0 }) });
    const res = await t.svc.openConversation("ws1", "c1", { source: "user", actorId: "u1" });
    expect(res.changed).toBe(true);
    expect(t.writes()[0]).toMatchObject({
      where: { id: "c1", workspaceId: "ws1", status: "closed" },
      data: { status: "human", openedSource: "user", closedAt: null, closingCategoryId: null, closingSummary: null },
    });
    expect(t.eventTypes()).toEqual(["reopened"]);
    expect(t.triggers()[0]).toMatchObject({ triggerType: "conversation_opened", payload: { source: "user" } });
  });

  it("is a no-op on an open conversation", async () => {
    const t = build();
    expect(await t.svc.openConversation("ws1", "c1", { source: "user" })).toEqual({ changed: false });
    expect(t.prisma.conversation.updateMany).not.toHaveBeenCalled();
  });
});

describe("ConversationStateService.snooze / unsnooze", () => {
  it("snoozes an open conversation", async () => {
    const t = build();
    const until = new Date(Date.now() + 3600_000);
    await t.svc.snooze("ws1", "c1", until, "u1");
    expect(t.writes()[0].data).toMatchObject({ snoozedUntil: until });
    expect(t.timeline.record).toHaveBeenCalledWith(expect.objectContaining({ type: "snoozed", data: { until: until.toISOString() } }));
  });

  it.each([
    ["past", new Date(Date.now() - 1000), "snooze.past"],
    ["too far", new Date(Date.now() + 400 * 24 * 3600_000), "snooze.too_far"],
    ["invalid", new Date("x"), "snooze.invalid"],
  ])("rejects a %s time", async (_l, until, code) => {
    const t = build();
    const err = await t.svc.snooze("ws1", "c1", until, "u1").catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code });
  });

  it("rejects snoozing a closed conversation", async () => {
    const t = build({ row: conv({ status: "closed" }) });
    const err = await t.svc.snooze("ws1", "c1", new Date(Date.now() + 3600_000)).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: "snooze.not_open" });
  });

  it("unsnooze claims a due snooze only once (dueBefore)", async () => {
    const t = build();
    const now = new Date();
    expect(await t.svc.unsnooze("ws1", "c1", { reason: "timer", dueBefore: now })).toEqual({ changed: true });
    expect(t.writes()[0].where).toEqual({ id: "c1", workspaceId: "ws1", snoozedUntil: { lte: now } });
    expect(t.timeline.record.mock.calls[0][0]).toMatchObject({ type: "unsnoozed", data: { reason: "timer" }, actor: { type: "system" } });
    t.prisma.conversation.updateMany.mockResolvedValue({ count: 0 });
    expect(await t.svc.unsnooze("ws1", "c1", { reason: "timer", dueBefore: now })).toEqual({ changed: false });
    expect(t.timeline.record).toHaveBeenCalledTimes(1);
  });
});

describe("ConversationStateService.onInbound", () => {
  it("a new conversation: openedAt/openedSource, opened event, conversation_opened with firstMessage", async () => {
    const t = build();
    const res = await t.svc.onInbound("ws1", "c1", { created: true, source: "contact", messageId: "m1", firstMessage: "hi" });
    expect(res).toEqual({ blocked: false });
    expect(t.writes()[0].data).toMatchObject({ openedSource: "contact" });
    expect(t.writes()[0].data.lastIncomingAt).toBeInstanceOf(Date);
    expect(t.eventTypes()).toEqual(["opened"]);
    expect(t.triggers()[0].payload).toMatchObject({ source: "contact", firstMessage: "hi" });
  });

  it("a new conversation from an ad opens with source ad", async () => {
    const t = build({ row: conv({ adSourceId: "ad1" }) });
    await t.svc.onInbound("ws1", "c1", { created: true, source: "contact" });
    expect(t.writes()[0].data.openedSource).toBe("ad");
    expect(t.triggers()[0].payload.source).toBe("ad");
  });

  it("detects a reopen (the DB trigger flipped status, closedAt still set) and claims it on closedAt", async () => {
    const t = build({ row: conv({ status: "human", closedAt: T0 }) });
    await t.svc.onInbound("ws1", "c1", { created: false });
    expect(t.writes()[0].where).toEqual({ id: "c1", workspaceId: "ws1", closedAt: T0 });
    expect(t.writes()[0].data).toMatchObject({ closedAt: null, closingCategoryId: null, closingSummary: null, openedSource: "contact" });
    expect(t.eventTypes()).toEqual(["reopened"]);
    expect(t.triggers()[0]).toMatchObject({ triggerType: "conversation_opened", payload: { source: "contact" } });
  });

  it("a concurrent reopen that lost the claim records nothing", async () => {
    const t = build({ row: conv({ status: "human", closedAt: T0 }), count: 0 });
    await t.svc.onInbound("ws1", "c1", { created: false });
    expect(t.timeline.record).not.toHaveBeenCalled();
    expect(t.triggers()).toEqual([]);
  });

  it("a still-closed status (backfilled history older than the close) is not a reopen", async () => {
    const t = build({ row: conv({ status: "closed", closedAt: T0 }) });
    await t.svc.onInbound("ws1", "c1", { created: false });
    expect(t.writes()[0].data).toEqual({ lastIncomingAt: expect.any(Date) });
    expect(t.eventTypes()).toEqual([]);
  });

  it("an inbound message clears a snooze", async () => {
    const t = build({ row: conv({ snoozedUntil: new Date(Date.now() + 3600_000) }) });
    await t.svc.onInbound("ws1", "c1", { created: false });
    expect(t.writes()[0].data.snoozedUntil).toBeNull();
    expect(t.timeline.record.mock.calls[0][0]).toMatchObject({ type: "unsnoozed", data: { reason: "inbound" } });
  });

  it("a plain message on an open thread only stamps lastIncomingAt", async () => {
    const t = build();
    await t.svc.onInbound("ws1", "c1", { created: false });
    expect(t.writes()[0]).toEqual({ where: { id: "c1", workspaceId: "ws1" }, data: { lastIncomingAt: expect.any(Date) } });
    expect(t.timeline.record).not.toHaveBeenCalled();
  });

  it("returns blocked for a blocked contact and fires no trigger", async () => {
    const t = build({ row: conv({ contact: { ...conv().contact, blockedAt: T0 } }) });
    expect(await t.svc.onInbound("ws1", "c1", { created: true })).toEqual({ blocked: true });
    expect(t.triggers()).toEqual([]);
  });

  it("asks LIFECYCLE_SERVICE.isBlocked when blockedAt is not loaded; its failure is not-blocked", async () => {
    const lc = { isBlocked: jest.fn().mockResolvedValue(true) };
    const t = build({ lifecycle: lc });
    expect(await t.svc.onInbound("ws1", "c1", { created: true })).toEqual({ blocked: true });
    expect(lc.isBlocked).toHaveBeenCalledWith("ws1", "k1");
    expect(t.triggers()).toEqual([]);
    lc.isBlocked.mockRejectedValue(new Error("down"));
    const t2 = build({ lifecycle: lc });
    expect(await t2.svc.onInbound("ws1", "c1", { created: true })).toEqual({ blocked: false });
  });

  it("never throws: a missing conversation or a DB error is blocked:false", async () => {
    const t = build({ row: null });
    expect(await t.svc.onInbound("ws1", "x", { created: false })).toEqual({ blocked: false });
    t.prisma.conversation.findFirst.mockRejectedValue(new Error("down"));
    expect(await t.svc.onInbound("ws1", "x", { created: false })).toEqual({ blocked: false });
  });
});

describe("ConversationStateService.onStaffOutbound", () => {
  it("stamps lastHumanReplyAt and never throws", async () => {
    const t = build();
    await t.svc.onStaffOutbound("ws1", "c1", { userId: "u1" });
    expect(t.writes()[0]).toEqual({ where: { id: "c1", workspaceId: "ws1" }, data: { lastHumanReplyAt: expect.any(Date) } });
    t.prisma.conversation.updateMany.mockRejectedValue(new Error("down"));
    await expect(t.svc.onStaffOutbound("ws1", "c1", {})).resolves.toBeUndefined();
  });
});

describe("sweeps", () => {
  it("sweepSnoozes unsnoozes every due conversation it claims", async () => {
    const t = build();
    t.prisma.conversation.findMany.mockResolvedValue([
      { id: "c1", workspaceId: "ws1" },
      { id: "c2", workspaceId: "ws1" },
    ]);
    t.prisma.conversation.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    const now = new Date();
    expect(await t.svc.sweepSnoozes(now)).toBe(1);
    expect(t.prisma.conversation.findMany.mock.calls[0][0].where).toEqual({ snoozedUntil: { lte: now } });
  });

  it("sweepAutoClose closes only eligible conversations, with the claim guard", async () => {
    const now = new Date("2026-12-19T12:00:00Z");
    const t = build();
    t.prisma.workspace.findMany.mockResolvedValue([{ id: "ws1", autoCloseMinutes: 60 }]);
    const replied = new Date("2026-12-19T10:30:00Z");
    t.prisma.conversation.findMany.mockResolvedValue([
      { id: "c1", lastHumanReplyAt: replied, lastIncomingAt: new Date("2026-12-19T10:00:00Z") },
      { id: "c2", lastHumanReplyAt: replied, lastIncomingAt: new Date("2026-12-19T10:45:00Z") }, // customer wrote after
    ]);
    expect(await t.svc.sweepAutoClose(now)).toBe(1);
    const scan = t.prisma.conversation.findMany.mock.calls[0][0].where;
    expect(scan).toEqual({
      workspaceId: "ws1",
      status: { in: ["human", "pending_customer"] },
      snoozedUntil: null,
      lastHumanReplyAt: { not: null, lte: new Date("2026-12-19T11:00:00Z") },
      NOT: { aiEnabled: true, aiPausedAt: null },
    });
    const w = t.writes()[0];
    expect(w.where).toMatchObject({ status: { in: ["human", "pending_customer"] }, snoozedUntil: null, lastHumanReplyAt: replied });
    expect(w.data.closedBySource).toBe("auto_close");
  });

  it("autoCloseEligible", () => {
    const cutoff = new Date("2026-12-19T11:00:00Z");
    expect(autoCloseEligible({ lastHumanReplyAt: null, lastIncomingAt: null }, cutoff)).toBe(false);
    expect(autoCloseEligible({ lastHumanReplyAt: new Date("2026-12-19T11:30:00Z"), lastIncomingAt: null }, cutoff)).toBe(false);
    expect(autoCloseEligible({ lastHumanReplyAt: new Date("2026-12-19T10:00:00Z"), lastIncomingAt: null }, cutoff)).toBe(true);
    expect(
      autoCloseEligible({ lastHumanReplyAt: new Date("2026-12-19T10:00:00Z"), lastIncomingAt: new Date("2026-12-19T10:01:00Z") }, cutoff),
    ).toBe(false);
  });
});

it("closeActor maps sources to timeline actors", () => {
  expect(closeActor("user", "u1")).toEqual({ type: "user", id: "u1" });
  expect(closeActor("auto_close")).toEqual({ type: "system", id: null });
  expect(closeActor("contact")).toEqual({ type: "contact", id: null });
  expect(closeActor("api", "k")).toEqual({ type: "api", id: "k" });
});
