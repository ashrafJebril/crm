/* eslint-disable @typescript-eslint/no-explicit-any */
import { ConflictException } from "@nestjs/common";
import { makeFakePrisma, withAdvisoryLocks } from "../channels/test-prisma";
import { FacebookService } from "./facebook.service";
import { InstagramService } from "./instagram.service";

/**
 * parity:meta — Messenger / Instagram sends pick messaging_type from the
 * window: RESPONSE < 24 h, MESSAGE_TAG + HUMAN_AGENT for staff in 24 h – 7 d
 * (stored in Message.messagingTag), 409 after 7 d; automations only < 24 h.
 */

const H = 3_600_000;
const PAGE = "104211112222333";
const IG = "17841400000000001";
const PSID = "6789012345678901";
const IGSID = "1122334455667788";

function build(lastInboundAgoMs: number | null, channel: "facebook" | "instagram") {
  const ext = channel === "facebook" ? PSID : IGSID;
  const messages: any[] =
    lastInboundAgoMs === null
      ? []
      : [{ id: "in1", workspaceId: "ws1", conversationId: "cv1", from: "them", body: "hi", createdAt: new Date(Date.now() - lastInboundAgoMs) }];
  const prisma: any = makeFakePrisma({
    integration: [
      { id: "fb", workspaceId: "ws1", platform: "facebook", provider: "meta", pageId: PAGE, accessToken: "PAGE_TOKEN" },
      { id: "ig", workspaceId: "ws1", platform: "instagram", provider: "meta", pageId: IG, accessToken: "PAGE_TOKEN" },
    ],
    contact: [{ id: "ct1", workspaceId: "ws1", externalSource: channel, externalId: ext, name: "C" }],
    conversation: [{ id: "cv1", workspaceId: "ws1", contactId: "ct1", channel, unread: 3 }],
    message: messages,
  } as any);
  withAdvisoryLocks(prisma);
  const media = { resolveExternalUrl: jest.fn(async () => "https://cdn.example/x.jpg") };
  const state = { onStaffOutbound: jest.fn() };
  const bodies: any[] = [];
  let n = 0;
  const fetchSpy = jest.spyOn(global, "fetch").mockImplementation((async (_u: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    n += 1;
    return new Response(JSON.stringify({ message_id: `m_sent_${n}`, recipient_id: ext }), { status: 200 });
  }) as any);
  return { prisma, media, state, bodies, fetchSpy };
}

afterEach(() => jest.restoreAllMocks());

describe.each(["facebook", "instagram"] as const)("%s sends", (channel) => {
  const send = (b: ReturnType<typeof build>, opts: { automated?: boolean; actorId?: string } = {}) =>
    channel === "facebook"
      ? new FacebookService(b.prisma, b.media as any, b.state as any).sendDirectMessage("ws1", PSID, "رد", undefined, opts)
      : new InstagramService(b.prisma, b.media as any, b.state as any).sendInConversation("ws1", "cv1", "رد", undefined, opts.actorId, { automated: opts.automated });

  it("inside 24h: RESPONSE, stored with its mid, no tag", async () => {
    const b = build(2 * H, channel);
    const out: any = await send(b, { actorId: "u1" });
    expect(b.bodies[0]).toMatchObject({ messaging_type: "RESPONSE" });
    expect(b.bodies[0].tag).toBeUndefined();
    expect(out).toMatchObject({ messagingType: "RESPONSE", tag: null });
    const stored = b.prisma.db.message.find((m: any) => m.from === "human");
    expect(stored).toMatchObject({ metaMessageId: "m_sent_1", messagingTag: null, sentById: "u1", deliveryStatus: "sent" });
    expect(b.prisma.db.conversation[0].unread).toBe(0);
    expect(b.state.onStaffOutbound).toHaveBeenCalledWith("ws1", "cv1", { userId: "u1" });
  });

  it("24h–7d staff send: MESSAGE_TAG + HUMAN_AGENT, tag stored", async () => {
    const b = build(3 * 24 * H, channel);
    await send(b, { actorId: "u1" });
    expect(b.bodies[0]).toMatchObject({ messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" });
    expect(b.prisma.db.message.find((m: any) => m.from === "human")).toMatchObject({ messagingTag: "HUMAN_AGENT" });
  });

  it("24h–7d automated send: 409, nothing sent", async () => {
    const b = build(25 * H, channel);
    await expect(send(b, { automated: true })).rejects.toBeInstanceOf(ConflictException);
    expect(b.fetchSpy).not.toHaveBeenCalled();
  });

  it("after 7 days: 409 messaging.window_closed, nothing sent", async () => {
    const b = build(8 * 24 * H, channel);
    await expect(send(b)).rejects.toMatchObject({ response: { code: "messaging.window_closed" } });
    expect(b.fetchSpy).not.toHaveBeenCalled();
  });

  it("an echo that arrived first is adopted, not duplicated", async () => {
    const b = build(H, channel);
    b.prisma.db.message.push({ id: "echo", workspaceId: "ws1", conversationId: "cv1", from: "human", isEcho: true, metaMessageId: "m_sent_1", body: "رد" });
    await send(b, { actorId: "u9" });
    const rows = b.prisma.db.message.filter((m: any) => m.metaMessageId === "m_sent_1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "echo", isEcho: false, sentById: "u9" });
  });
});

describe("live Graph thread with no stored conversation", () => {
  it("Facebook sends RESPONSE (Meta decides) and stores nothing", async () => {
    const b = build(null, "facebook");
    b.prisma.db.contact.length = 0;
    await new FacebookService(b.prisma, b.media as any).sendDirectMessage("ws1", "unknown-psid", "x");
    expect(b.bodies[0]).toMatchObject({ messaging_type: "RESPONSE" });
    expect(b.prisma.db.message).toHaveLength(0);
  });
  it("a stored conversation with no customer message is closed (409)", async () => {
    const b = build(null, "instagram");
    await expect(new InstagramService(b.prisma, b.media as any).sendDirectMessage("ws1", IGSID, "x")).rejects.toBeInstanceOf(ConflictException);
  });
});
