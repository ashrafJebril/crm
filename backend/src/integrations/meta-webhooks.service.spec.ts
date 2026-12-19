/* eslint-disable @typescript-eslint/no-explicit-any */
import { makeFakePrisma, withAdvisoryLocks } from "../channels/test-prisma";
import { MetaWebhooksService, STANDALONE_REFERRAL_MS } from "./meta-webhooks.service";
import { UNSUPPORTED_BODY } from "../common/meta-attachments";
import { WORKFLOW_TRIGGER_EVENT } from "../workflows/workflow-events";

const PAGE = "104211112222333";
const IG = "17841400000000001";
const PSID = "6789012345678901";
const IGSID = "1122334455667788";
const T0 = Date.parse("2026-12-19T09:00:00.000Z");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
const CDN = "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=17999&signature=AbC";

function setup(opts: { blocked?: boolean; seed?: Record<string, any[]>; raw?: any } = {}) {
  const prisma: any = makeFakePrisma({
    integration: [
      { id: "int_fb", workspaceId: "ws1", platform: "facebook", provider: "meta", pageId: PAGE },
      { id: "int_ig", workspaceId: "ws1", platform: "instagram", provider: "meta", pageId: IG },
    ],
    ...(opts.seed ?? {}),
  } as any);
  const locks = withAdvisoryLocks(prisma);
  const realtime = { emitToWorkspace: jest.fn() };
  const adReferrals = { captureMetaDm: jest.fn(async () => ({ adSourceId: "ad1", firstTouch: true })) };
  const media = {
    ingestInboundAttachment: jest.fn(async (i: any) => ({ id: `med_${i.fileName}`, mimeType: i.attachmentType === "video" ? "video/mp4" : "image/jpeg" })),
  };
  const state = { onInbound: jest.fn(async () => ({ blocked: !!opts.blocked })) };
  const events = { emit: jest.fn() };
  const svc = new MetaWebhooksService(prisma, realtime as any, adReferrals as any, media as any, opts.raw, state as any, events as any);
  svc.fetchImpl = jest.fn(async () => new Response(new Uint8Array(JPEG), { status: 200, headers: { "content-type": "image/jpeg" } }));
  return { prisma, locks, realtime, adReferrals, media, state, events, svc };
}

const page = (...messaging: any[]) => ({ object: "page", entry: [{ id: PAGE, time: T0, messaging }] });
const ig = (...messaging: any[]) => ({ object: "instagram", entry: [{ id: IG, time: T0, messaging }] });
const fromPsid = (message: any, ts = T0) => ({ sender: { id: PSID }, recipient: { id: PAGE }, timestamp: ts, message });
const fromIgsid = (message: any, ts = T0) => ({ sender: { id: IGSID }, recipient: { id: IG }, timestamp: ts, message });

describe("MetaWebhooksService — customer messages", () => {
  it("text: stores the message, creates the thread (unread 1), onInbound(created, contact), workflow trigger", async () => {
    const { prisma, svc, state, events, realtime } = setup();
    const out = await svc.handle(page(fromPsid({ mid: "m_1", text: "مرحبا" })));
    expect(out).toEqual({ ok: true, processed: 1 });
    const [conv] = prisma.db.conversation;
    expect(conv).toMatchObject({ workspaceId: "ws1", channel: "facebook", status: "human", unread: 1, lastFrom: "them", preview: "مرحبا" });
    expect(prisma.db.message[0]).toMatchObject({ from: "them", body: "مرحبا", metaMessageId: "m_1", conversationId: conv.id });
    expect(state.onInbound).toHaveBeenCalledWith("ws1", conv.id, expect.objectContaining({ created: true, source: "contact", messageId: prisma.db.message[0].id, firstMessage: "مرحبا" }));
    expect(events.emit).toHaveBeenCalledWith(WORKFLOW_TRIGGER_EVENT, expect.objectContaining({ triggerType: "message_received", workspaceId: "ws1" }));
    expect(realtime.emitToWorkspace).toHaveBeenCalledWith("ws1", "inbox.activity", expect.objectContaining({ channel: "facebook" }));
  });

  it("image: re-hosts the media, sets attach + attachments, body [image]", async () => {
    const { prisma, svc, media } = setup();
    await svc.handle(page(fromPsid({ mid: "m_img", attachments: [{ type: "image", payload: { url: CDN } }] })));
    const msg = prisma.db.message[0];
    expect(msg.body).toBe("[image]");
    expect(msg.attach).toBe("med_facebook-m_img-1");
    expect(msg.attachments).toEqual([expect.objectContaining({ type: "image", url: CDN, mediaId: "med_facebook-m_img-1", mime: "image/jpeg" })]);
    expect(media.ingestInboundAttachment).toHaveBeenCalledTimes(1);
  });

  it("ig_reel share: caption in the body, video re-hosted", async () => {
    const { prisma, svc } = setup();
    const reel = { type: "ig_reel", payload: { reel_video_id: "18011", title: "فستان J12 — متوفر", url: "https://scontent.cdninstagram.com/o1/v/t16/reel.mp4" } };
    await svc.handle(ig(fromIgsid({ mid: "aWdfZAG1_reel", attachments: [reel] })));
    const msg = prisma.db.message[0];
    expect(msg.body).toBe("[reel] فستان J12 — متوفر");
    expect(msg.attachments[0]).toMatchObject({ type: "ig_reel", caption: "فستان J12 — متوفر", link: reel.payload.url, mediaId: expect.any(String), mime: "video/mp4" });
    expect(prisma.db.conversation[0].channel).toBe("instagram");
  });

  it("ig_post share keeps the media id and caption", async () => {
    const { prisma, svc } = setup();
    await svc.handle(ig(fromIgsid({ mid: "m_post", attachments: [{ type: "ig_post", payload: { ig_post_media_id: "18022", title: "New in", url: CDN } }] })));
    expect(prisma.db.message[0].body).toBe("[post] New in");
    expect(prisma.db.message[0].attachments[0].raw.payload.ig_post_media_id).toBe("18022");
  });

  it("story mention and story reply", async () => {
    const { prisma, svc } = setup();
    await svc.handle(ig(fromIgsid({ mid: "m_sm", attachments: [{ type: "story_mention", payload: { url: CDN } }] })));
    await svc.handle(ig(fromIgsid({ mid: "m_sr", text: "بكم هاد؟", reply_to: { story: { id: "17900", url: CDN } } }, T0 + 1000)));
    expect(prisma.db.message[0]).toMatchObject({ body: "[story_mention]" });
    expect(prisma.db.message[0].attachments[0].type).toBe("story_mention");
    expect(prisma.db.message[1]).toMatchObject({ body: "بكم هاد؟" });
    expect(prisma.db.message[1].attachments[0]).toMatchObject({ type: "story_reply", title: "17900" });
  });

  it("unsupported: readable body + unsupported attachment", async () => {
    const { prisma, svc } = setup();
    await svc.handle(ig(fromIgsid({ mid: "m_unsup", is_unsupported: true })));
    expect(prisma.db.message[0].body).toBe(UNSUPPORTED_BODY);
    expect(prisma.db.message[0].attachments).toEqual([expect.objectContaining({ type: "unsupported" })]);
  });

  it("postback: the tapped title is the message", async () => {
    const { prisma, svc } = setup();
    await svc.handle(page({ sender: { id: PSID }, recipient: { id: PAGE }, timestamp: T0, postback: { mid: "m_pb", title: "اطلب الآن", payload: "ORDER" } }));
    expect(prisma.db.message[0]).toMatchObject({ body: "اطلب الآن", metaMessageId: "m_pb", from: "them" });
  });

  it("existing thread: unread increments; a blocked contact gets no unread bump and no workflow", async () => {
    const { prisma, svc, events } = setup({ blocked: true });
    await svc.handle(page(fromPsid({ mid: "m_b1", text: "1" })));
    await svc.handle(page(fromPsid({ mid: "m_b2", text: "2" }, T0 + 1)));
    expect(prisma.db.conversation[0].unread).toBe(0);
    expect(prisma.db.message).toHaveLength(2);
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("redelivery stores nothing and bumps nothing", async () => {
    const { prisma, svc, state } = setup();
    const body = page(fromPsid({ mid: "m_r", text: "hi" }));
    await svc.handle(body);
    await svc.handle(body);
    expect(prisma.db.message).toHaveLength(1);
    expect(prisma.db.conversation[0].unread).toBe(1);
    expect(state.onInbound).toHaveBeenCalledTimes(1);
  });

  it("duplicate delivery race: two concurrent deliveries → one row, one unread, one onInbound", async () => {
    const { prisma, svc, state, locks } = setup({
      seed: { contact: [{ id: "ct1", workspaceId: "ws1", externalSource: "facebook", externalId: PSID }], conversation: [{ id: "cv1", workspaceId: "ws1", contactId: "ct1", channel: "facebook", unread: 0 }] },
    });
    const body = page(fromPsid({ mid: "m_race", text: "race" }));
    await Promise.all([svc.handle(body), svc.handle(body)]);
    expect(prisma.db.message.filter((m: any) => m.metaMessageId === "m_race")).toHaveLength(1);
    expect(prisma.db.conversation[0].unread).toBe(1);
    expect(state.onInbound).toHaveBeenCalledTimes(1);
    expect(locks.order.length).toBeGreaterThanOrEqual(1);
  });

  it("a message referral → source ad (new thread) and captured", async () => {
    const { prisma, svc, state, adReferrals } = setup();
    const referral = { source: "ADS", type: "OPEN_THREAD", ad_id: "120210000000001", ads_context_data: { ad_title: "Winter sale" } };
    await svc.handle(page(fromPsid({ mid: "m_ad", text: "مهتم", referral })));
    expect(state.onInbound).toHaveBeenCalledWith("ws1", expect.any(String), expect.objectContaining({ created: true, source: "ad" }));
    expect(adReferrals.captureMetaDm).toHaveBeenCalledWith(referral, expect.objectContaining({ messageId: prisma.db.message[0].id, workspaceId: "ws1" }));
  });

  it("standalone referral then message: the next message within 30 min carries it", async () => {
    const referral = { source: "ADS", type: "OPEN_THREAD", ad_id: "120210000000002" };
    const raw = {
      register: jest.fn(),
      run: jest.fn((_p: string, _b: unknown, fn: any) => fn({ workspaceIds: new Set(), replay: false })),
      recentStandaloneReferral: jest.fn(async () => ({ referral, at: new Date(T0 - 60_000) })),
    };
    const { prisma, svc, adReferrals } = setup({
      raw,
      seed: { contact: [{ id: "ct1", workspaceId: "ws1", externalSource: "facebook", externalId: PSID }], conversation: [{ id: "cv1", workspaceId: "ws1", contactId: "ct1", channel: "facebook", unread: 0 }] },
    });
    // the click itself: kept raw, stores nothing
    await svc.handle(page({ sender: { id: PSID }, recipient: { id: PAGE }, timestamp: T0 - 60_000, referral }));
    expect(prisma.db.message).toHaveLength(0);
    await svc.handle(page(fromPsid({ mid: "m_after", text: "السعر؟" })));
    expect(raw.recentStandaloneReferral).toHaveBeenCalledWith(PSID, PAGE, new Date(T0 - STANDALONE_REFERRAL_MS));
    expect(adReferrals.captureMetaDm).toHaveBeenCalledWith(referral, expect.objectContaining({ conversationId: "cv1", messageId: prisma.db.message[0].id }));
    expect(raw.run).toHaveBeenCalledWith("meta_page", expect.anything(), expect.any(Function));
  });

  it("standalone referral is not re-attached to a later message", async () => {
    const referral = { source: "ADS", ad_id: "3" };
    const raw = { register: jest.fn(), run: jest.fn((_p: string, _b: unknown, fn: any) => fn({ workspaceIds: new Set(), replay: false })), recentStandaloneReferral: jest.fn(async () => ({ referral, at: new Date(T0 - 60_000) })) };
    const { svc, adReferrals } = setup({ raw });
    await svc.handle(page(fromPsid({ mid: "m_a1", text: "1" })));
    await svc.handle(page(fromPsid({ mid: "m_a2", text: "2" }, T0 + 5_000)));
    expect(adReferrals.captureMetaDm).toHaveBeenCalledTimes(1);
  });
});

describe("MetaWebhooksService — echoes", () => {
  it("echo with no thread: outgoing human isEcho, thread created closed (openedSource echo), no unread/AI/workflow/onInbound", async () => {
    const { prisma, svc, state, events } = setup();
    await svc.handle(page({ sender: { id: PAGE }, recipient: { id: PSID }, timestamp: T0, message: { mid: "m_echo", is_echo: true, app_id: 263902037430900, text: "أهلا، كيف نساعدك؟" } }));
    const [conv] = prisma.db.conversation;
    expect(conv).toMatchObject({ status: "closed", openedSource: "echo", unread: 0, lastFrom: "human" });
    expect(prisma.db.message[0]).toMatchObject({ from: "human", isEcho: true, body: "أهلا، كيف نساعدك؟", metaMessageId: "m_echo", deliveryStatus: "sent" });
    expect(state.onInbound).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
    expect(prisma.db.contact[0].externalId).toBe(PSID);
  });

  it("echo on an existing thread keeps its status and unread", async () => {
    const { prisma, svc } = setup({
      seed: { contact: [{ id: "ct1", workspaceId: "ws1", externalSource: "instagram", externalId: IGSID }], conversation: [{ id: "cv1", workspaceId: "ws1", contactId: "ct1", channel: "instagram", unread: 2, status: "human" }] },
    });
    await svc.handle(ig({ sender: { id: IG }, recipient: { id: IGSID }, timestamp: T0, message: { mid: "m_e2", is_echo: true, attachments: [{ type: "image", payload: { url: CDN } }] } }));
    expect(prisma.db.conversation[0]).toMatchObject({ unread: 2, status: "human" });
    expect(prisma.db.message[0]).toMatchObject({ isEcho: true, body: "[image]", attach: expect.any(String) });
  });

  it("skips the echo of a message we sent (mid already stored)", async () => {
    const { prisma, svc } = setup({ seed: { message: [{ id: "ours", workspaceId: "ws1", conversationId: "cv1", from: "human", metaMessageId: "m_ours" }] } });
    await svc.handle(page({ sender: { id: PAGE }, recipient: { id: PSID }, timestamp: T0, message: { mid: "m_ours", is_echo: true, text: "x" } }));
    expect(prisma.db.message).toHaveLength(1);
    expect(prisma.db.conversation).toHaveLength(0);
  });
});

describe("MetaWebhooksService — reactions, reads, deliveries", () => {
  const seed = () => ({
    contact: [{ id: "ct1", workspaceId: "ws1", externalSource: "facebook", externalId: PSID }],
    conversation: [{ id: "cv1", workspaceId: "ws1", contactId: "ct1", channel: "facebook", unread: 0 }],
    message: [
      { id: "o1", workspaceId: "ws1", conversationId: "cv1", from: "human", metaMessageId: "m_o1", deliveryStatus: "sent", createdAt: new Date(T0 - 7_200_000) },
      { id: "o2", workspaceId: "ws1", conversationId: "cv1", from: "ai", metaMessageId: "m_o2", deliveryStatus: "delivered", createdAt: new Date(T0 - 3_600_000) },
      { id: "o3", workspaceId: "ws1", conversationId: "cv1", from: "human", metaMessageId: "m_o3", deliveryStatus: "failed", createdAt: new Date(T0 - 1_800_000) },
      { id: "o4", workspaceId: "ws1", conversationId: "cv1", from: "human", metaMessageId: "m_o4", deliveryStatus: "sent", createdAt: new Date(T0 + 3_600_000) },
      { id: "i1", workspaceId: "ws1", conversationId: "cv1", from: "them", metaMessageId: "m_i1", deliveryStatus: null, createdAt: new Date(T0 - 100) },
    ],
  });

  it("reaction sets Message.reaction; unreact clears it; the page's own reaction is ignored", async () => {
    const { prisma, svc } = setup({ seed: seed() });
    await svc.handle(page({ sender: { id: PSID }, recipient: { id: PAGE }, timestamp: T0, reaction: { mid: "m_o1", action: "react", reaction: "love", emoji: "❤️" } }));
    expect(prisma.db.message.find((m: any) => m.id === "o1").reaction).toBe("❤️");
    await svc.handle(page({ sender: { id: PAGE }, recipient: { id: PSID }, timestamp: T0, reaction: { mid: "m_i1", action: "react", emoji: "👍" } }));
    expect(prisma.db.message.find((m: any) => m.id === "i1").reaction).toBeUndefined();
    await svc.handle(page({ sender: { id: PSID }, recipient: { id: PAGE }, timestamp: T0, reaction: { mid: "m_o1", action: "unreact" } }));
    expect(prisma.db.message.find((m: any) => m.id === "o1").reaction).toBeNull();
  });

  it("Messenger read watermark marks outbound up to the watermark read (never a failed one, never later ones)", async () => {
    const { prisma, svc } = setup({ seed: seed() });
    await svc.handle(page({ sender: { id: PSID }, recipient: { id: PAGE }, timestamp: T0 + 10, read: { watermark: T0 } }));
    const st = (id: string) => prisma.db.message.find((m: any) => m.id === id).deliveryStatus;
    expect([st("o1"), st("o2"), st("o3"), st("o4"), st("i1")]).toEqual(["read", "read", "failed", "sent", null]);
  });

  it("Instagram read.mid marks outbound up to that message read", async () => {
    const s = seed();
    s.contact[0].externalSource = "instagram";
    s.contact[0].externalId = IGSID;
    s.conversation[0].channel = "instagram";
    const { prisma, svc } = setup({ seed: s });
    await svc.handle(ig({ sender: { id: IGSID }, recipient: { id: IG }, timestamp: T0, read: { mid: "m_o2" } }));
    const st = (id: string) => prisma.db.message.find((m: any) => m.id === id).deliveryStatus;
    expect([st("o1"), st("o2"), st("o4")]).toEqual(["read", "read", "sent"]);
  });

  it("delivery.mids → delivered, never over read", async () => {
    const s = seed();
    s.message[0].deliveryStatus = "read";
    const { prisma, svc } = setup({ seed: s });
    await svc.handle(page({ sender: { id: PSID }, recipient: { id: PAGE }, timestamp: T0, delivery: { mids: ["m_o1", "m_o4"], watermark: T0 - 7_300_000 } }));
    const st = (id: string) => prisma.db.message.find((m: any) => m.id === id).deliveryStatus;
    expect([st("o1"), st("o4")]).toEqual(["read", "delivered"]);
  });

  it("an unknown page stores nothing", async () => {
    const { prisma, svc } = setup();
    const out = await svc.handle({ object: "page", entry: [{ id: "999", messaging: [fromPsid({ mid: "x", text: "x" })] }] });
    expect(out).toEqual({ ok: true, processed: 0 });
    expect(prisma.db.message).toHaveLength(0);
  });
});
