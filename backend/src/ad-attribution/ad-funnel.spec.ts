import { makeFakePrisma } from "../channels/test-prisma";
import { AdCodesService } from "./ad-codes.service";
import { AdFunnelService } from "./ad-funnel.service";

/**
 * How far an ad's (and a message code's) customers got in the pipeline:
 * "conversations → filled the form → invited → activated" is a pipeline with
 * those stages.
 */

const day = (d: number, h = 9) => new Date(Date.UTC(2026, 10, d, h));
const Q = { from: "2026-11-01", to: "2026-11-30" };

const stage = (key: string, order: number, over: Record<string, unknown> = {}, pipelineId = "P") => ({
  id: `${pipelineId}-${key}`,
  workspaceId: "ws1",
  pipelineId,
  key,
  label: key,
  labelAr: key,
  color: "ink",
  order,
  groupKey: key,
  isTerminal: false,
  isWon: false,
  ...over,
});
let n = 0;
const touch = (adSourceId: string, conversationId: string, contactId: string, at: Date) => ({
  id: `r${++n}`,
  workspaceId: "ws1",
  adSourceId,
  conversationId,
  contactId,
  messageId: `rm${n}`,
  provider: "meta",
  firstTouch: true,
  referredAt: at,
});
const ticket = (id: string, contactId: string, stageKey: string, over: Record<string, unknown> = {}, pipelineId = "P") => ({
  id,
  workspaceId: "ws1",
  pipelineId,
  stageId: `${pipelineId}-${stageKey}`,
  contactId,
  closedAt: null,
  ...over,
});
const move = (ticketId: string, toStage: string) => ({ id: `a${++n}`, workspaceId: "ws1", ticketId, kind: "stage_changed", toStage });

const seed = (over: Parameters<typeof makeFakePrisma>[0] = {}) =>
  makeFakePrisma({
    workspace: [{ id: "ws1", timezone: "UTC" }],
    pipeline: [
      // The default pipeline is passed over for the leads one, as in the sales insights.
      { id: "D", workspaceId: "ws1", key: "retail", name: "Retail", nameAr: "تجزئة", kind: "deals", isDefault: true, archivedAt: null, createdAt: day(1) },
      { id: "P", workspaceId: "ws1", key: "signup", name: "Sign-up", nameAr: "التسجيل", kind: "leads", isDefault: false, archivedAt: null, createdAt: day(2) },
    ],
    ticketStage: [
      // Seeded out of order: the report sorts by `order`.
      stage("activated", 3, { isTerminal: true, isWon: true }),
      stage("new", 0),
      stage("invited", 2),
      stage("form", 1),
      stage("lost", 4, { isTerminal: true }),
      stage("won", 0, { isTerminal: true, isWon: true }, "D"),
    ],
    adSource: [
      { id: "ad-1", workspaceId: "ws1", sourceType: "ad", sourceId: "111", adName: "K1 video", headline: "Join" },
      { id: "ad-2", workspaceId: "ws1", sourceType: "ad", sourceId: "222", adName: null, headline: null },
      { id: "ad-x", workspaceId: "ws2", sourceType: "ad", sourceId: "999", adName: "Foreign", headline: null },
    ],
    adReferral: [
      touch("ad-1", "c1", "p1", day(10)),
      touch("ad-1", "c1", "p1", day(13)),
      touch("ad-1", "c2", "p2", day(11)),
      touch("ad-1", "c3", "p3", day(12)),
      touch("ad-2", "c4", "p4", day(10)),
      // Outside the range, and another workspace.
      touch("ad-2", "c5", "p5", new Date(Date.UTC(2026, 9, 1))),
      { ...touch("ad-x", "cx", "px", day(10)), workspaceId: "ws2" },
    ],
    ticket: [
      // p1 went new → form → invited.
      ticket("t1", "p1", "invited"),
      // p1's won ticket in another pipeline is not this funnel's.
      ticket("t1d", "p1", "won", { closedAt: day(20) }, "D"),
      // p2 filled the form, then was moved back: it still reached the form.
      ticket("t2", "p2", "new"),
      // p3 has no ticket.
      // p4: a sale closed before the ad is not the ad's; the ticket opened after it is.
      ticket("t4-old", "p4", "activated", { closedAt: day(2) }),
      ticket("t4", "p4", "new"),
    ],
    ticketActivity: [
      move("t1", "new"),
      move("t1", "form"),
      move("t1", "invited"),
      move("t2", "new"),
      move("t2", "form"),
      move("t2", "new"),
      move("t4-old", "activated"),
      move("t4", "new"),
      // A stage key that no longer exists is ignored.
      move("t4", "deleted_stage"),
    ],
    ...over,
  });

const STAGES = ["new", "form", "invited", "activated", "lost"];
const reached = (...counts: number[]) => Object.fromEntries(STAGES.map((k, i) => [`P-${k}`, counts[i] ?? 0]));

describe("GET /ad-sources/funnel", () => {
  it("per ad: conversations, customers with a ticket, and those who reached each stage", async () => {
    const res = await new AdFunnelService(seed()).ads("ws1", Q);
    expect(res.range).toEqual({ ...Q, tz: "UTC" });
    expect(res.unavailable).toBeNull();
    expect(res.pipeline).toMatchObject({ id: "P", name: "Sign-up", nameAr: "التسجيل" });
    expect(res.pipeline?.stages.map((s) => s.key)).toEqual(STAGES);
    expect(res.pipeline?.stages[3]).toMatchObject({ id: "P-activated", isWon: true, isTerminal: true, order: 3 });
    expect(res.ads).toEqual([
      { id: "ad-1", sourceId: "111", sourceType: "ad", adName: "K1 video", headline: "Join", conversations: 3, leads: 2, reached: reached(2, 2, 1, 0, 0) },
      { id: "ad-2", sourceId: "222", sourceType: "ad", adName: null, headline: null, conversations: 1, leads: 1, reached: reached(1, 0, 0, 0, 0) },
    ]);
    expect(res.totalAds).toBe(2);
  });

  it("a ticket closed after the ad's touch counts, with every stage it reached", async () => {
    const prisma = seed();
    prisma.db.ticket.find((t: any) => t.id === "t1").stageId = "P-activated";
    prisma.db.ticket.find((t: any) => t.id === "t1").closedAt = day(20);
    prisma.db.ticketActivity.push(move("t1", "activated"));
    const res = await new AdFunnelService(prisma).ads("ws1", Q);
    expect(res.ads[0]).toMatchObject({ id: "ad-1", leads: 2, reached: reached(2, 2, 1, 1, 0) });
  });

  it("without tickets.view or without a pipeline: conversations only, and the reason", async () => {
    const forbidden = await new AdFunnelService(seed(), { viewerCan: async () => false } as never).ads("ws1", Q, { userId: "u1" });
    expect(forbidden).toMatchObject({ pipeline: null, unavailable: "forbidden", totalAds: 2 });
    expect(forbidden.ads.map((a) => [a.id, a.conversations, a.leads, a.reached])).toEqual([
      ["ad-1", 3, 0, {}],
      ["ad-2", 1, 0, {}],
    ]);
    const allowed = await new AdFunnelService(seed(), { viewerCan: async () => true } as never).ads("ws1", Q, { userId: "u1" });
    expect(allowed.unavailable).toBeNull();

    const none = await new AdFunnelService(seed({ pipeline: [] })).ads("ws1", Q);
    expect(none).toMatchObject({ pipeline: null, unavailable: "no_pipeline" });
    expect(none.ads[0]).toMatchObject({ conversations: 3, leads: 0, reached: {} });
  });

  it("falls back to the default pipeline; an empty range has no rows; bad dates are 400", async () => {
    const prisma = seed();
    prisma.db.pipeline.find((p: any) => p.id === "P").archivedAt = day(3);
    expect((await new AdFunnelService(prisma).ads("ws1", Q)).pipeline).toMatchObject({ id: "D" });

    const empty = await new AdFunnelService(seed()).ads("ws1", { from: "2026-12-05", to: "2026-12-06" });
    expect(empty).toMatchObject({ ads: [], totalAds: 0, unavailable: null });
    await expect(new AdFunnelService(seed()).ads("ws1", { from: "2026-11-30", to: "2026-11-01" })).rejects.toMatchObject({
      response: { message: "ads.range_invalid" },
    });
  });
});

describe("GET /ad-sources/codes carries the same funnel", () => {
  it("per code: the customers whose first message carried it, and the stages they reached", async () => {
    const m = (conversationId: string, body: string, at: Date) => ({ id: `m${++n}`, workspaceId: "ws1", conversationId, from: "them", body, t: "09:00", createdAt: at });
    const conv = (id: string, contactId: string, channel: string) => ({ id, workspaceId: "ws1", contactId, channel, adSourceId: null });
    const prisma = seed({
      conversation: [conv("c1", "p1", "facebook"), conv("c2", "p2", "instagram"), conv("c4", "p4", "facebook")],
      message: [m("c1", "K1", day(10)), m("c2", "hello K1", day(11)), m("c4", "K2", day(10))],
    });
    const res = await new AdCodesService(prisma).report("ws1", { ...Q, codes: "K1,K2,K3" });
    expect(res.unavailable).toBeNull();
    expect(res.pipeline?.stages.map((s) => s.key)).toEqual(STAGES);
    expect(res.codes).toEqual([
      { code: "K1", conversations: 2, fromAds: 0, byChannel: { facebook: 1, instagram: 1 }, leads: 2, reached: reached(2, 2, 1, 0, 0) },
      { code: "K2", conversations: 1, fromAds: 0, byChannel: { facebook: 1 }, leads: 1, reached: reached(1, 0, 0, 0, 0) },
      { code: "K3", conversations: 0, fromAds: 0, byChannel: {}, leads: 0, reached: reached() },
    ]);

    // Without tickets.view the conversation counts stay, the stage figures do not.
    const funnel = new AdFunnelService(prisma, { viewerCan: async () => false } as never);
    const hidden = await new AdCodesService(prisma, funnel).report("ws1", { ...Q, codes: "K1" }, { userId: "u1" });
    expect(hidden).toMatchObject({ pipeline: null, unavailable: "forbidden" });
    expect(hidden.codes).toEqual([{ code: "K1", conversations: 2, fromAds: 0, byChannel: { facebook: 1, instagram: 1 }, leads: 0, reached: {} }]);
  });
});
