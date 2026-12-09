/**
 * Ad attribution against a REAL Postgres: the touch keys (`messageId` /
 * `eventKey`), the JSONB `referralRaw`, the message-code report's ILIKE and
 * `MIN(createdAt)` queries, and the pipeline funnel. Skipped unless
 * ADS_TEST_DATABASE_URL points at a migrated database (the rest of the suite
 * stays DB-free). Seeds one throwaway workspace and deletes it.
 */
import { PrismaService } from "../prisma/prisma.service";
import { AdCodesService } from "./ad-codes.service";
import { AdFunnelService } from "./ad-funnel.service";
import { AdReferralService } from "./ad-referral.service";
import { AdSourcesService } from "./ad-sources.service";
import { parseMetaReferral } from "./referral";

const url = process.env.ADS_TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

const day = (n: number, h = 9) => new Date(Date.UTC(2026, 10, n, h));
const Q = { from: "2026-11-01", to: "2026-11-30" };

const WHATSAPP = { source_id: "120210000000001", source_type: "ad", headline: "Join", body: "Sign up", ctwa_clid: "clid-1", extra: { nested: ["a", 1, null] } };
const MESSENGER = { ref: "K1", ad_id: "120230000000001", source: "ADS", type: "OPEN_THREAD", ads_context_data: { ad_title: "Join Kewy", post_id: "1_2" } };

d("ad attribution against Postgres", () => {
  let prisma: PrismaService;
  let ads: AdReferralService;
  let ws = "";
  const tag = `zz-ads-${Date.now().toString(36)}`;
  const stage: Record<string, string> = {};
  let pipelineId = "";
  let ticketNo = 0;

  /** A contact with one conversation and its customer messages. */
  async function thread(name: string, channel: string, msgs: Array<[body: string, at: Date, from?: string]>) {
    const contact = await prisma.raw.contact.create({
      data: { workspaceId: ws, name, industry: "—", lifecycle: "lead", source: channel, lastSeen: "now" },
    });
    const conv = await prisma.raw.conversation.create({
      data: { workspaceId: ws, contactId: contact.id, channel, lastAt: "now", lastFrom: "them", preview: "", status: "human", intent: "", confidence: 0 },
    });
    const messages: string[] = [];
    for (const [body, createdAt, from] of msgs) {
      const m = await prisma.raw.message.create({ data: { workspaceId: ws, conversationId: conv.id, from: from ?? "them", body, t: "09:00", createdAt } });
      messages.push(m.id);
    }
    return { contactId: contact.id, conversationId: conv.id, messages };
  }

  /** A ticket of the contact, now in `stageKey`, having moved through `moves`. */
  async function ticket(contactId: string, stageKey: string, moves: string[], closedAt: Date | null = null) {
    const t = await prisma.raw.ticket.create({
      data: { workspaceId: ws, pipelineId, stageId: stage[stageKey], contactId, number: ++ticketNo, title: "Lead", closedAt },
    });
    for (const toStage of moves) {
      await prisma.raw.ticketActivity.create({ data: { workspaceId: ws, ticketId: t.id, kind: "stage_changed", toStage } });
    }
    return t.id;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    prisma = new PrismaService();
    ads = new AdReferralService(prisma);
    ws = (await prisma.raw.workspace.create({ data: { name: `Ads ${tag}`, slug: tag, timezone: "UTC" } })).id;
    pipelineId = (
      await prisma.raw.pipeline.create({ data: { workspaceId: ws, key: "signup", name: "Sign-up", nameAr: "التسجيل", kind: "leads" } })
    ).id;
    const stages: Array<[string, boolean, boolean]> = [
      ["new", false, false],
      ["form", false, false],
      ["invited", false, false],
      ["activated", true, true],
    ];
    for (const [i, [key, isTerminal, isWon]] of stages.entries()) {
      const s = await prisma.raw.ticketStage.create({
        data: { workspaceId: ws, pipelineId, key, label: key, labelAr: key, color: "ink", order: i, groupKey: key, isTerminal, isWon },
      });
      stage[key] = s.id;
    }
  }, 60_000);

  afterAll(async () => {
    if (ws) await prisma.raw.workspace.delete({ where: { id: ws } });
    await prisma?.onModuleDestroy();
  }, 60_000);

  it("stores a touch with its raw referral once per message, and a touch with no message once per event", async () => {
    const a = await thread("Sara", "whatsapp", [["مرحبا K1", day(10)]]);
    const base = { workspaceId: ws, channelId: null, conversationId: a.conversationId, contactId: a.contactId };
    const first = await ads.capture({ ...base, provider: "meta", messageId: a.messages[0], referral: parseMetaReferral(WHATSAPP)!, at: day(10) });
    expect(first).toMatchObject({ firstTouch: true });
    // A redelivery of the same message.
    expect(await ads.capture({ ...base, provider: "meta", messageId: a.messages[0], referral: parseMetaReferral(WHATSAPP)!, at: day(10) })).toBeNull();

    // Two clicks in the existing thread, each with no message; the second event is delivered twice.
    const click = (eventKey: string, at: Date) =>
      ads.capture({ ...base, provider: "meta", messageId: null, eventKey, referral: parseMetaReferral(MESSENGER)!, at });
    expect(await click("meta:facebook:PAGE:PSID:1", day(11))).toMatchObject({ firstTouch: false });
    expect(await click("meta:facebook:PAGE:PSID:2", day(12))).toMatchObject({ firstTouch: false });
    expect(await click("meta:facebook:PAGE:PSID:2", day(12))).toBeNull();
    // Neither key: not stored.
    expect(await ads.capture({ ...base, provider: "meta", messageId: null, referral: parseMetaReferral(MESSENGER)!, at: day(13) })).toBeNull();

    const rows = await prisma.raw.adReferral.findMany({ where: { workspaceId: ws, conversationId: a.conversationId }, orderBy: { referredAt: "asc" } });
    expect(rows.map((r) => [r.messageId, r.eventKey, r.firstTouch, r.ctwaClid])).toEqual([
      [a.messages[0], null, true, "clid-1"],
      [null, "meta:facebook:PAGE:PSID:1", false, null],
      [null, "meta:facebook:PAGE:PSID:2", false, null],
    ]);
    expect(rows[0].referralRaw).toEqual(WHATSAPP);
    expect(rows[1].referralRaw).toEqual(MESSENGER);
    const conv = await prisma.raw.conversation.findUniqueOrThrow({ where: { id: a.conversationId } });
    expect(conv.adSourceId).toBe(first!.adSourceId);
    expect(conv.adReferredAt).toEqual(day(10));

    // The ad's conversation list: newest first, the message's text, null for a touch with no message.
    const list = await new AdSourcesService(prisma).conversations(ws, first!.adSourceId, undefined, Q);
    expect(list.items.map((i) => [i.messageText, i.firstTouch])).toEqual([["مرحبا K1", true]]);
    const messenger = await prisma.raw.adSource.findFirstOrThrow({ where: { workspaceId: ws, sourceId: MESSENGER.ad_id } });
    const clicks = await new AdSourcesService(prisma).conversations(ws, messenger.id, undefined, Q);
    expect(clicks.items.map((i) => i.messageText)).toEqual([null, null]);
  }, 60_000);

  it("counts conversations per message code and how far their customers got", async () => {
    // b: first message carries k2 in lower case; reached the form, then moved back.
    const b = await thread("Badr", "instagram", [["hi k2 please", day(11)]]);
    await ticket(b.contactId, "new", ["new", "form", "new"]);
    // c: the code comes later: not a first touch.
    await thread("Cala", "whatsapp", [["Hello", day(9)], ["K2", day(12)]]);
    // e: our own message is not the customer's; substring only.
    await thread("Eman", "facebook", [["Send K2", day(7, 8), "human"], ["OK2 K20", day(7, 9)]]);
    // f: a sale closed before the message is not counted; no open ticket.
    const f = await thread("Fadi", "facebook", [["K3", day(15)]]);
    await ticket(f.contactId, "activated", ["new", "activated"], day(2));

    const res = await new AdCodesService(prisma).report(ws, { ...Q, codes: "K1,K2,K3,K9" });
    expect(res.truncated).toBe(false);
    expect(res.unavailable).toBeNull();
    expect(res.pipeline?.stages.map((s) => s.key)).toEqual(["new", "form", "invited", "activated"]);
    const reached = (...n: number[]) => Object.fromEntries(["new", "form", "invited", "activated"].map((k, i) => [stage[k], n[i] ?? 0]));
    expect(res.codes).toEqual([
      // Sara's thread from the first test: a WhatsApp ad referral, no ticket.
      { code: "K1", conversations: 1, fromAds: 1, byChannel: { whatsapp: 1 }, leads: 0, reached: reached() },
      { code: "K2", conversations: 1, fromAds: 0, byChannel: { instagram: 1 }, leads: 1, reached: reached(1, 1, 0, 0) },
      { code: "K3", conversations: 1, fromAds: 0, byChannel: { facebook: 1 }, leads: 0, reached: reached() },
      { code: "K9", conversations: 0, fromAds: 0, byChannel: {}, leads: 0, reached: reached() },
    ]);
  }, 60_000);

  it("per ad: conversations, customers with a ticket, and the stages they reached", async () => {
    const sara = await prisma.raw.contact.findFirstOrThrow({ where: { workspaceId: ws, name: "Sara" } });
    await ticket(sara.id, "invited", ["new", "form", "invited"]);
    const res = await new AdFunnelService(prisma).ads(ws, Q);
    expect(res.pipeline).toMatchObject({ id: pipelineId, name: "Sign-up" });
    const byAd = new Map(res.ads.map((a) => [a.sourceId, a]));
    const reached = (...n: number[]) => Object.fromEntries(["new", "form", "invited", "activated"].map((k, i) => [stage[k], n[i] ?? 0]));
    // Both ads touched the same conversation, so each has its one customer.
    expect(byAd.get(WHATSAPP.source_id)).toMatchObject({ conversations: 1, leads: 1, reached: reached(1, 1, 1, 0) });
    expect(byAd.get(MESSENGER.ad_id)).toMatchObject({ conversations: 1, leads: 1, reached: reached(1, 1, 1, 0), headline: "Join Kewy" });
    expect(res.totalAds).toBe(2);
  }, 60_000);
});
