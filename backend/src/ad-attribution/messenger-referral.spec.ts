import { Logger } from "@nestjs/common";
import { makeFakePrisma } from "../channels/test-prisma";
import { MetaWebhooksService } from "../integrations/meta-webhooks.service";
import { ZernioService } from "../integrations/zernio.service";
import { AdReferralService } from "./ad-referral.service";
import type { FetchCreative } from "./creative-rehost";
import { parseMetaReferral, parseZernioReferral } from "./referral";

/**
 * Messenger and Instagram ad referrals, through the real webhook handlers
 * (Zernio `handleEvent`, the direct Meta callback) over the in-memory Prisma
 * with the real AdReferralService. No HTTP: the creative fetcher is a stub.
 */

const NOW = new Date("2026-12-09T09:00:00.000Z");
const at = (min: number) => new Date(NOW.getTime() + min * 60_000);
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

/** Meta's ad referral (messaging_referrals reference; Instagram webhook examples). */
const AD = {
  ref: "K1",
  ad_id: "120230000000001",
  source: "ADS",
  type: "OPEN_THREAD",
  ads_context_data: {
    ad_title: "Join Kewy",
    photo_url: "https://scontent.xx.fbcdn.net/v/ad.jpg?oh=1",
    video_url: "https://video.xx.fbcdn.net/v/ad.mp4",
    post_id: "111_222",
  },
};
const AD_2 = { ...AD, ad_id: "120230000000002", ads_context_data: { ad_title: "Second ad" } };
/** An m.me / ig.me link: a referral, but not an ad. */
const LINK = { ref: "summer", source: "SHORTLINK", type: "OPEN_THREAD" };

beforeAll(() => {
  jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, "debug").mockImplementation(() => undefined);
});
afterAll(() => jest.restoreAllMocks());

describe("Messenger / Instagram referral object (pure)", () => {
  it("reads the ad id, title and creative; what Meta does not send stays null", () => {
    expect(parseMetaReferral(AD)).toEqual({
      sourceId: "120230000000001",
      sourceType: "ad",
      headline: "Join Kewy",
      body: null,
      mediaType: "video",
      mediaUrl: AD.ads_context_data.photo_url,
      videoUrl: AD.ads_context_data.video_url,
      sourceUrl: null,
      welcomeText: null,
      ctwaClid: null,
      names: null,
      raw: AD,
    });
    expect(parseMetaReferral({ ad_id: "5", source: "ADS", ads_context_data: { photo_url: "https://x.example/p.jpg" } })).toMatchObject({
      sourceId: "5",
      mediaType: "image",
      headline: null,
      videoUrl: null,
    });
    // A non-https creative link is dropped, never rewritten.
    expect(parseMetaReferral({ ad_id: "5", ads_context_data: { photo_url: "http://x.example/p.jpg" } })).toMatchObject({ mediaUrl: null, mediaType: null });
  });

  it("a link referral is not an ad: nothing is captured and no drop key is logged", () => {
    const keys: string[] = [];
    expect(parseMetaReferral(LINK, (k) => keys.push(k))).toBeNull();
    expect(parseMetaReferral({ ref: "x" }, (k) => keys.push(k))).toBeNull();
    expect(parseMetaReferral({ ad_id: "not an id!" }, (k) => keys.push(k))).toBeNull();
    expect(keys).toEqual([]);
  });

  it("Zernio: metadata.referral on a message, the root referral of referral.received, and its own ad id as fallback", () => {
    expect(parseZernioReferral({ event: "message.received", message: { metadata: { referral: AD } } })).toMatchObject({
      sourceId: "120230000000001",
      sourceType: "ad",
      raw: { referral: AD },
    });
    expect(parseZernioReferral({ event: "referral.received", referral: AD })).toMatchObject({ sourceId: "120230000000001", raw: { referral: AD } });
    expect(parseZernioReferral({ event: "referral.received", referral: LINK })).toBeNull();
    // Zernio documents `ad_id` for Messenger only: on Instagram its own attribution names the ad.
    const ig = { ref: "K1", source: "ADS", type: "OPEN_THREAD" };
    expect(parseZernioReferral({ event: "message.received", metadata: { referral: ig, ad: { adId: "777", synced: false } } })).toMatchObject({
      sourceId: "777",
      sourceType: "ad",
    });
  });
});

const channel = (id: string, kind: string) => ({
  id,
  workspaceId: "ws1",
  kind,
  provider: "zernio",
  externalId: `acc-${id}`,
  displayName: id,
  status: "active",
  isDefault: true,
  integrationId: null,
  secretsEnc: null,
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
});

function world(seed: Parameters<typeof makeFakePrisma>[0] = {}) {
  const prisma = makeFakePrisma({
    channel: [channel("FB", "facebook"), channel("IG", "instagram")],
    integration: [
      { id: "i-fb", workspaceId: "ws1", platform: "facebook", pageId: "PAGE" },
      { id: "i-ig", workspaceId: "ws1", platform: "instagram", pageId: "IGUSER" },
    ],
    ...seed,
  });
  const fetchCreative = jest.fn<ReturnType<FetchCreative>, Parameters<FetchCreative>>(async () => ({ buffer: PNG, mimeType: "image/png" }));
  let n = 0;
  const media = {
    ingestBuffer: jest.fn(async (input: { workspaceId: string; mimeType: string }) => {
      const row = { id: `media_${++n}`, workspaceId: input.workspaceId, mimeType: input.mimeType };
      prisma.db.media = [...(prisma.db.media ?? []), row];
      return row;
    }),
  };
  const ads = new AdReferralService(prisma, media as never, fetchCreative);
  const realtime = { emitToWorkspace: jest.fn() };
  const zernio = new ZernioService(
    prisma,
    realtime as never,
    {} as never,
    {} as never,
    { onInboundMessage: jest.fn(async () => {}), onOutboundReply: jest.fn(async () => {}) } as never,
    { enabled: false } as never,
    { isConfigured: () => false } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    ads,
  );
  const meta = new MetaWebhooksService(prisma, realtime as never, ads);
  return { prisma, ads, zernio, meta, realtime };
}

/** Zernio inbound DM on `platform`, optionally carrying a referral under `message.metadata`. */
const zMessage = (platform: "facebook" | "instagram", id: string, referral: unknown, text = "Hello K1") => ({
  event: "message.received",
  message: {
    id,
    platform,
    direction: "incoming",
    text,
    sender: { id: "PSID-1", name: "Sara" },
    ...(referral ? { metadata: { referral } } : {}),
  },
  conversation: { id: "zc-1", participantId: "PSID-1", participantName: "Sara" },
  account: { accountId: platform === "facebook" ? "acc-FB" : "acc-IG", platform },
});

const zReferral = (platform: "facebook" | "instagram", id: string | undefined, referral: unknown, over: Record<string, unknown> = {}) => ({
  ...(id ? { id } : {}),
  event: "referral.received",
  timestamp: at(5).toISOString(),
  referral,
  sender: { id: "PSID-1" },
  conversation: { id: "zc-1" },
  account: { accountId: platform === "facebook" ? "acc-FB" : "acc-IG", platform },
  ...over,
});

describe("Zernio: Messenger / Instagram ad referrals", () => {
  it.each(["facebook", "instagram"] as const)("%s: the first message of a thread an ad opened is its first touch", async (platform) => {
    const w = world();
    await w.zernio.handleEvent(zMessage(platform, "zm-1", AD) as never);
    await w.ads.drain();
    expect(w.prisma.db.adSource).toHaveLength(1);
    expect(w.prisma.db.adSource[0]).toMatchObject({ workspaceId: "ws1", sourceType: "ad", sourceId: AD.ad_id, headline: "Join Kewy", mediaType: "video" });
    const conv = w.prisma.db.conversation[0];
    const msg = w.prisma.db.message[0];
    expect(conv).toMatchObject({ channel: platform, adSourceId: w.prisma.db.adSource[0].id });
    expect(w.prisma.db.adReferral).toHaveLength(1);
    expect(w.prisma.db.adReferral[0]).toMatchObject({
      conversationId: conv.id,
      messageId: msg.id,
      eventKey: null,
      provider: "zernio",
      firstTouch: true,
      ctwaClid: null,
      referralRaw: { referral: AD },
    });
    // A link referral and a plain message change nothing.
    await w.zernio.handleEvent(zMessage(platform, "zm-2", LINK) as never);
    await w.zernio.handleEvent(zMessage(platform, "zm-3", null) as never);
    expect(w.prisma.db.message).toHaveLength(3);
    expect(w.prisma.db.adReferral).toHaveLength(1);
  });

  it("referral.received: an ad click in an existing thread is a touch with no message; a redelivery is a no-op", async () => {
    const w = world();
    await w.zernio.handleEvent(zMessage("facebook", "zm-1", null) as never);
    const conv = w.prisma.db.conversation[0];
    expect(conv.adSourceId ?? null).toBeNull();

    expect(await w.zernio.handleEvent(zReferral("facebook", "evt_1", AD) as never)).toEqual({ ok: true, captured: true });
    await w.ads.drain();
    expect(w.prisma.db.message).toHaveLength(1);
    expect(w.prisma.db.adReferral).toHaveLength(1);
    expect(w.prisma.db.adReferral[0]).toMatchObject({
      conversationId: conv.id,
      messageId: null,
      eventKey: "zernio:evt_1",
      firstTouch: true,
      referredAt: at(5),
      referralRaw: { referral: AD },
    });
    expect(conv.adSourceId).toBe(w.prisma.db.adSource[0].id);
    expect(conv.adReferredAt).toEqual(at(5));
    expect(w.realtime.emitToWorkspace).toHaveBeenCalledWith("ws1", "inbox.activity", expect.objectContaining({ conversationId: conv.id }));

    // Zernio delivers at least once.
    expect(await w.zernio.handleEvent(zReferral("facebook", "evt_1", AD) as never)).toEqual({ ok: true, captured: false });
    expect(w.prisma.db.adReferral).toHaveLength(1);

    // A later click on another ad is a touch, but the first touch stays.
    await w.zernio.handleEvent(zReferral("facebook", "evt_2", AD_2) as never);
    expect(w.prisma.db.adReferral).toHaveLength(2);
    expect(w.prisma.db.adReferral[1]).toMatchObject({ firstTouch: false, eventKey: "zernio:evt_2" });
    expect(conv.adSourceId).toBe(w.prisma.db.adSource[0].id);
  });

  it("referral.received without an event id is keyed by sender and time", async () => {
    const w = world();
    await w.zernio.handleEvent(zMessage("instagram", "zm-1", null) as never);
    await w.zernio.handleEvent(zReferral("instagram", undefined, AD) as never);
    await w.zernio.handleEvent(zReferral("instagram", undefined, AD) as never);
    expect(w.prisma.db.adReferral).toHaveLength(1);
    expect(w.prisma.db.adReferral[0].eventKey).toBe(`zernio:acc-IG:PSID-1:${at(5).getTime()}`);
  });

  it("referral.received never creates a contact or a thread, and never fails the webhook", async () => {
    const w = world();
    // No thread here yet.
    expect(await w.zernio.handleEvent(zReferral("facebook", "evt_1", AD) as never)).toEqual({ ok: true, captured: false });
    // Unknown account, no sender, no key, a link referral.
    await w.zernio.handleEvent(zMessage("facebook", "zm-1", null) as never);
    for (const evt of [
      zReferral("facebook", "evt_2", AD, { account: { accountId: "nope", platform: "facebook" } }),
      zReferral("facebook", "evt_3", AD, { sender: {} }),
      zReferral("facebook", undefined, AD, { timestamp: undefined }),
      zReferral("facebook", "evt_4", LINK),
    ]) {
      expect(await w.zernio.handleEvent(evt as never)).toEqual({ ok: true, captured: false });
    }
    expect(w.prisma.db.contact).toHaveLength(1);
    expect(w.prisma.db.conversation).toHaveLength(1);
    expect(w.prisma.db.adReferral ?? []).toHaveLength(0);

    // A storage failure is swallowed: Zernio must not redeliver over attribution.
    w.prisma.contact.findFirst.mockRejectedValueOnce(new Error("db down"));
    expect(await w.zernio.handleEvent(zReferral("facebook", "evt_5", AD) as never)).toEqual({ ok: true });
  });
});

/** The direct Meta callback: one `messaging` event for the Page or the Instagram account. */
const metaEvent = (object: "page" | "instagram", messaging: Record<string, unknown>) => ({
  object,
  entry: [{ id: object === "page" ? "PAGE" : "IGUSER", time: NOW.getTime(), messaging: [messaging] }],
});
const from = (min: number) => ({ sender: { id: "PSID-1" }, recipient: { id: "PAGE" }, timestamp: at(min).getTime() });

describe("Meta direct: Messenger / Instagram ad referrals", () => {
  it.each([
    ["page", "facebook"],
    ["instagram", "instagram"],
  ] as const)("%s: message.referral is the first touch of the thread the ad opened", async (object, channelKind) => {
    const w = world();
    await w.meta.handle(metaEvent(object, { ...from(1), message: { mid: "m.1", text: "K1", referral: AD } }));
    await w.ads.drain();
    const conv = w.prisma.db.conversation[0];
    const msg = w.prisma.db.message[0];
    expect(conv).toMatchObject({ channel: channelKind, adSourceId: w.prisma.db.adSource[0].id, adReferredAt: at(1) });
    expect(w.prisma.db.adReferral).toHaveLength(1);
    expect(w.prisma.db.adReferral[0]).toMatchObject({
      messageId: msg.id,
      eventKey: null,
      provider: "meta",
      firstTouch: true,
      referredAt: at(1),
      referralRaw: AD,
    });
    // Meta redelivers on a slow answer: the message and the touch are stored once.
    await w.meta.handle(metaEvent(object, { ...from(1), message: { mid: "m.1", text: "K1", referral: AD } }));
    expect(w.prisma.db.message).toHaveLength(1);
    expect(w.prisma.db.adReferral).toHaveLength(1);
  });

  it("a standalone referral and a Get Started postback are touches of the existing thread", async () => {
    const w = world();
    await w.meta.handle(metaEvent("page", { ...from(1), message: { mid: "m.1", text: "Hi" } }));
    const conv = w.prisma.db.conversation[0];

    await w.meta.handle(metaEvent("page", { ...from(2), referral: AD }));
    await w.ads.drain();
    expect(w.prisma.db.message).toHaveLength(1);
    expect(w.prisma.db.adReferral).toHaveLength(1);
    expect(w.prisma.db.adReferral[0]).toMatchObject({
      conversationId: conv.id,
      messageId: null,
      eventKey: `meta:facebook:PAGE:PSID-1:${at(2).getTime()}`,
      firstTouch: true,
      referredAt: at(2),
    });
    expect(conv.adSourceId).toBe(w.prisma.db.adSource[0].id);

    // The same event again, then a postback from another ad.
    await w.meta.handle(metaEvent("page", { ...from(2), referral: AD }));
    expect(w.prisma.db.adReferral).toHaveLength(1);
    await w.meta.handle(metaEvent("page", { ...from(3), postback: { title: "Get Started", payload: "GO", referral: AD_2 } }));
    expect(w.prisma.db.adReferral).toHaveLength(2);
    expect(w.prisma.db.adReferral[1]).toMatchObject({ firstTouch: false, messageId: null });
    expect(conv.adSourceId).toBe(w.prisma.db.adSource[0].id);
    // A postback itself is still not stored as a message.
    expect(w.prisma.db.message).toHaveLength(1);
  });

  it("without a thread, a link referral, or the page's own echo: nothing is stored", async () => {
    const w = world();
    await w.meta.handle(metaEvent("page", { ...from(1), referral: AD }));
    expect(w.prisma.db.contact ?? []).toHaveLength(0);
    expect(w.prisma.db.conversation ?? []).toHaveLength(0);

    await w.meta.handle(metaEvent("page", { ...from(2), message: { mid: "m.1", text: "Hi", referral: LINK } }));
    await w.meta.handle(metaEvent("page", { ...from(3), referral: LINK }));
    await w.meta.handle(metaEvent("page", { sender: { id: "PAGE" }, timestamp: at(4).getTime(), referral: AD }));
    await w.meta.handle(metaEvent("page", { sender: { id: "PSID-1" }, referral: AD }));
    expect(w.prisma.db.message).toHaveLength(1);
    expect(w.prisma.db.adReferral ?? []).toHaveLength(0);
    expect(w.prisma.db.conversation[0].adSourceId ?? null).toBeNull();
  });
});
