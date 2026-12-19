import { makeParityPrisma } from "../orders/test-parity-prisma";
import { WORKFLOW_TRIGGER_EVENT } from "../workflows/workflow-events";
import { AdReferralService } from "./ad-referral.service";
import type { NormalizedReferral } from "./referral";

/** respond.io parity: what a captured referral does beyond SP-15 (contact touches, timeline, trigger). */

const at = (d: string) => new Date(`2026-11-${d}T10:00:00.000Z`);

const ref = (sourceId: string, over: Partial<NormalizedReferral> = {}): NormalizedReferral => ({
  sourceId,
  sourceType: "ad",
  headline: "Spring sale",
  body: null,
  mediaType: null,
  mediaUrl: null,
  videoUrl: null,
  sourceUrl: "https://fb.me/x",
  welcomeText: null,
  ctwaClid: `clid-${sourceId}`,
  names: null,
  ...over,
});

function world() {
  const prisma = makeParityPrisma({
    contact: [{ id: "k1", workspaceId: "ws1", name: "Lona", phone: "+962790000001", email: null, lifecycle: "lead", firstAdReferralId: null, lastAdReferralId: null }],
    conversation: [
      { id: "cv1", workspaceId: "ws1", contactId: "k1", channel: "whatsapp", channelId: "ch1", adSourceId: null },
      { id: "cv2", workspaceId: "ws1", contactId: "k1", channel: "whatsapp", channelId: "ch1", adSourceId: null },
    ],
    message: [
      { id: "m1", workspaceId: "ws1", conversationId: "cv1", body: "بدي اسأل عن الجلابية", createdAt: at("03") },
      { id: "m2", workspaceId: "ws1", conversationId: "cv2", body: "hi", createdAt: at("06") },
      { id: "m0", workspaceId: "ws1", conversationId: "cv2", body: "older", createdAt: at("01") },
    ],
  } as never);
  const timeline = { record: jest.fn(async () => ({ id: "e" })) };
  const emitter = { emit: jest.fn() };
  const svc = new AdReferralService(prisma as never, undefined, jest.fn() as never, timeline as never, emitter as never);
  const ctx = (messageId: string, conversationId: string, when: Date) => ({
    workspaceId: "ws1",
    channelId: "ch1",
    conversationId,
    contactId: "k1",
    messageId,
    at: when,
  });
  return { prisma, svc, timeline, emitter, ctx };
}

describe("ad referral capture → contact touches, timeline, click_to_chat_ad", () => {
  it("first touch is set once, last touch follows the newest; event + trigger carry the ad", async () => {
    const w = world();
    await w.svc.capture({ ...w.ctx("m1", "cv1", at("03")), provider: "meta", referral: ref("111") });
    const r1 = w.prisma.db.adReferral.find((r: { messageId: string }) => r.messageId === "m1")!;
    expect(w.prisma.db.contact[0]).toMatchObject({ firstAdReferralId: r1.id, lastAdReferralId: r1.id });

    expect(w.timeline.record).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws1",
        conversationId: "cv1",
        type: "ad_referral",
        data: expect.objectContaining({ adId: "111", headline: "Spring sale", adName: null, adsetName: null, campaignName: null }),
      }),
    );
    expect(w.emitter.emit).toHaveBeenCalledWith(WORKFLOW_TRIGGER_EVENT, {
      workspaceId: "ws1",
      triggerType: "click_to_chat_ad",
      payload: expect.objectContaining({
        contact: expect.objectContaining({ id: "k1", name: "Lona" }),
        conversation: { id: "cv1", channel: "whatsapp", channelId: "ch1" },
        ad: expect.objectContaining({
          id: "111",
          headline: "Spring sale",
          sourceUrl: "https://fb.me/x",
          ctwaClid: "clid-111",
          channel: "whatsapp",
          firstMessage: "بدي اسأل عن الجلابية",
          referredAt: at("03").toISOString(),
        }),
      }),
    });

    await w.svc.capture({ ...w.ctx("m2", "cv2", at("06")), provider: "meta", referral: ref("222") });
    const r2 = w.prisma.db.adReferral.find((r: { messageId: string }) => r.messageId === "m2")!;
    expect(w.prisma.db.contact[0]).toMatchObject({ firstAdReferralId: r1.id, lastAdReferralId: r2.id });

    // A late-arriving older touch never moves the last touch backwards.
    await w.svc.capture({ ...w.ctx("m0", "cv2", at("01")), provider: "meta", referral: ref("333") });
    expect(w.prisma.db.contact[0]).toMatchObject({ firstAdReferralId: r1.id, lastAdReferralId: r2.id });
    expect(w.emitter.emit).toHaveBeenCalledTimes(3);
  });

  it("a redelivered message captures nothing and emits nothing again", async () => {
    const w = world();
    await w.svc.capture({ ...w.ctx("m1", "cv1", at("03")), provider: "meta", referral: ref("111") });
    await w.svc.capture({ ...w.ctx("m1", "cv1", at("03")), provider: "meta", referral: ref("111") });
    expect(w.prisma.db.adReferral).toHaveLength(1);
    expect(w.emitter.emit).toHaveBeenCalledTimes(1);
    expect(w.timeline.record).toHaveBeenCalledTimes(1);
  });

  it("a failing timeline never breaks the capture", async () => {
    const w = world();
    w.timeline.record.mockRejectedValueOnce(new Error("db down"));
    const res = await w.svc.capture({ ...w.ctx("m1", "cv1", at("03")), provider: "meta", referral: ref("111") });
    expect(res).toMatchObject({ firstTouch: true });
  });

  it("captureForMessage loads the conversation/contact from a stored message (all three shapes)", async () => {
    const w = world();
    const a = await w.svc.captureForMessage({ workspaceId: "ws1", messageId: "m1", shape: "normalized", raw: ref("111") });
    expect(a).toMatchObject({ firstTouch: true });
    expect(w.prisma.db.adReferral[0]).toMatchObject({ conversationId: "cv1", contactId: "k1", channelId: "ch1", referredAt: at("03") });

    const b = await w.svc.captureForMessage({
      workspaceId: "ws1",
      messageId: "m2",
      shape: "dm",
      raw: { ref: "x", ad_id: "23850000000000001", source: "ADS", type: "OPEN_THREAD", ads_context_data: { ad_title: "Red" } },
    });
    expect(b).not.toBeNull();
    const c = await w.svc.captureForMessage({
      workspaceId: "ws1",
      messageId: "m0",
      shape: "whatsapp",
      raw: { source_id: "120210000000009", source_type: "ad", ctwa_clid: "c9", headline: "H" },
    });
    expect(c).not.toBeNull();
    expect(w.prisma.db.adReferral).toHaveLength(3);

    expect(await w.svc.captureForMessage({ workspaceId: "ws1", messageId: "nope", shape: "normalized", raw: ref("1") })).toBeNull();
    expect(await w.svc.captureForMessage({ workspaceId: "other", messageId: "m1", shape: "normalized", raw: ref("1") })).toBeNull();
  });
});
