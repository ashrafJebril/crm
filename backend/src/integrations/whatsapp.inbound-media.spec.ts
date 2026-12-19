/* eslint-disable @typescript-eslint/no-explicit-any */
import { makeFakePrisma, withAdvisoryLocks } from "../channels/test-prisma";
import { WhatsAppService } from "./whatsapp.service";
import { WORKFLOW_TRIGGER_EVENT } from "../workflows/workflow-events";

/**
 * parity:meta — Meta-direct WhatsApp inbound: media is downloaded through the
 * Graph media endpoint and re-hosted (attach + attachments), every inbound
 * goes through CONVERSATION_STATE.onInbound, the insert is race-safe, the raw
 * body is stored, and coexistence echoes stay as they were.
 */

const PHONE_ID = "109876543210987";
const WA_ID = "962790000001";
const T = Math.floor(Date.parse("2026-12-19T09:00:00Z") / 1000);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);

function build(opts: { blocked?: boolean; raw?: any } = {}) {
  const prisma: any = makeFakePrisma({
    integration: [{ id: "int", workspaceId: "ws1", platform: "whatsapp", provider: "meta", pageId: PHONE_ID, accessToken: "WA_TOKEN", raw: "{}" }],
    channel: [
      {
        id: "ch1",
        workspaceId: "ws1",
        kind: "whatsapp",
        provider: "meta",
        externalId: PHONE_ID,
        displayName: "Main",
        status: "active",
        isDefault: true,
        integrationId: "int",
        secretsEnc: null,
        createdAt: new Date("2026-01-01"),
        updatedAt: new Date("2026-01-01"),
      },
    ],
  } as any);
  withAdvisoryLocks(prisma);
  const realtime = { emitToWorkspace: jest.fn() };
  const media = { ingestInboundAttachment: jest.fn(async (i: any) => ({ id: `med_${i.fileName}`, mimeType: "image/jpeg" })) };
  const pipeline = { onInboundMessage: jest.fn(), onOutboundReply: jest.fn() };
  const aiBridge = { isConfigured: () => true, notifyInbound: jest.fn() };
  const state = { onInbound: jest.fn(async () => ({ blocked: !!opts.blocked })) };
  const events = { emit: jest.fn() };
  const svc = new WhatsAppService(
    prisma,
    realtime as any,
    media as any,
    pipeline as any,
    aiBridge as any,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    opts.raw,
    state as any,
    events as any,
  );
  const fetchImpl = jest.fn(async (u: string) =>
    u.includes("lookaside")
      ? new Response(new Uint8Array(JPEG), { status: 200, headers: { "content-type": "image/jpeg" } })
      : new Response(JSON.stringify({ url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=777", mime_type: "image/jpeg" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
  );
  svc.fetchImpl = fetchImpl as any;
  return { prisma, svc, media, pipeline, aiBridge, state, events, fetchImpl, realtime };
}

const wa = (value: any) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: PHONE_ID, display_phone_number: "+962 6" }, ...value } }] }],
});
const msg = (m: any) => wa({ contacts: [{ wa_id: WA_ID, profile: { name: "Noor" } }], messages: [{ from: WA_ID, timestamp: String(T), ...m }] });

describe("WhatsApp inbound media (Meta-direct)", () => {
  it("image with caption: Graph media download with the token, re-hosted, attach + attachments, caption body", async () => {
    const { prisma, svc, media, fetchImpl } = build();
    await svc.handleWebhook(msg({ id: "wamid.IMG1", type: "image", image: { id: "777", mime_type: "image/jpeg", caption: "هاد الموديل" } }) as any);
    const m = prisma.db.message[0];
    expect(m).toMatchObject({ from: "them", body: "هاد الموديل", attach: "med_whatsapp-wamid.IMG1", metaMessageId: "wamid.IMG1" });
    expect(m.attachments).toEqual([expect.objectContaining({ type: "image", caption: "هاد الموديل", mediaId: "med_whatsapp-wamid.IMG1" })]);
    expect((fetchImpl.mock.calls as any[])[0][0]).toMatch(/\/777$/);
    for (const c of fetchImpl.mock.calls as any[]) expect(c[1].headers).toEqual({ Authorization: "Bearer WA_TOKEN" });
    expect(media.ingestInboundAttachment).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "ws1", attachmentType: "image" }));
  });

  it.each([
    ["video", { id: "v1", mime_type: "video/mp4" }, "[video]"],
    ["audio", { id: "a1", mime_type: "audio/ogg; codecs=opus", voice: true }, "[audio]"],
    ["document", { id: "d1", mime_type: "application/pdf", filename: "menu.pdf" }, "menu.pdf"],
    ["sticker", { id: "s1", mime_type: "image/webp", animated: false }, "[sticker]"],
  ])("%s is downloaded and stored", async (type, ref, body) => {
    const { prisma, svc } = build();
    await svc.handleWebhook(msg({ id: `wamid.${type}`, type, [type]: ref }) as any);
    const m = prisma.db.message[0];
    expect(m.body).toBe(body);
    expect(m.attach).toBeTruthy();
    expect(m.attachments[0].type).toBe(type === "document" ? "file" : type);
  });

  it("a failed download keeps the message with its placeholder", async () => {
    const { prisma, svc } = build();
    svc.fetchImpl = jest.fn(async () => new Response("{}", { status: 400 })) as any;
    await svc.handleWebhook(msg({ id: "wamid.F", type: "image", image: { id: "9" } }) as any);
    expect(prisma.db.message[0]).toMatchObject({ body: "[image]", attach: null });
    expect(prisma.db.message[0].attachments[0].mediaId).toBeNull();
  });

  it("text: onInbound(created), unread 1, pipeline, workflow trigger (no AI on a new thread with AI off)", async () => {
    const { prisma, svc, state, events, pipeline, aiBridge } = build();
    await svc.handleWebhook(msg({ id: "wamid.T1", type: "text", text: { body: "السلام عليكم" } }) as any);
    const [conv] = prisma.db.conversation;
    expect(conv.unread).toBe(1);
    expect(state.onInbound).toHaveBeenCalledWith("ws1", conv.id, expect.objectContaining({ created: true, source: "contact" }));
    expect(pipeline.onInboundMessage).toHaveBeenCalled();
    expect(events.emit).toHaveBeenCalledWith(WORKFLOW_TRIGGER_EVENT, expect.objectContaining({ triggerType: "message_received" }));
    expect(aiBridge.notifyInbound).toHaveBeenCalledTimes(0);
  });

  it("blocked contact: stored, but no unread bump, no pipeline, no workflow, no AI", async () => {
    const { prisma, svc, events, pipeline, aiBridge } = build({ blocked: true });
    await svc.handleWebhook(msg({ id: "wamid.B1", type: "text", text: { body: "x" } }) as any);
    expect(prisma.db.message).toHaveLength(1);
    expect(prisma.db.conversation[0].unread).toBe(0);
    expect(pipeline.onInboundMessage).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
    expect(aiBridge.notifyInbound).not.toHaveBeenCalled();
  });

  it("concurrent duplicate deliveries store one row", async () => {
    const { prisma, svc, state } = build();
    const body = msg({ id: "wamid.DUP", type: "text", text: { body: "dup" } });
    await Promise.all([svc.handleWebhook(body as any), svc.handleWebhook(body as any)]);
    expect(prisma.db.message.filter((m: any) => m.metaMessageId === "wamid.DUP")).toHaveLength(1);
    expect(state.onInbound).toHaveBeenCalledTimes(1);
  });

  it("coexistence echoes stay as before: no onInbound, no unread, no media download", async () => {
    const { prisma, svc, state, fetchImpl } = build();
    await svc.handleWebhook(wa({ message_echoes: [{ from: PHONE_ID, to: WA_ID, id: "wamid.E1", timestamp: String(T), type: "text", text: { body: "من الموبايل" } }] }) as any);
    expect(prisma.db.message[0]).toMatchObject({ from: "human", body: "من الموبايل" });
    expect(prisma.db.conversation[0].unread).toBe(0);
    expect(state.onInbound).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("stores the raw body through the raw store and registers the replay processor", async () => {
    const raw = { register: jest.fn(), run: jest.fn((_p: string, _b: unknown, fn: any) => fn({ workspaceIds: new Set(), replay: false })) };
    const { svc } = build({ raw });
    expect(raw.register).toHaveBeenCalledWith("meta_whatsapp", expect.any(Function));
    const body = msg({ id: "wamid.R", type: "text", text: { body: "r" } });
    await svc.handleWebhook(body as any);
    expect(raw.run).toHaveBeenCalledWith("meta_whatsapp", body, expect.any(Function));
    const ctx = { workspaceIds: new Set<string>(), replay: true };
    await (raw.register.mock.calls[0] as any)[1](body, ctx);
    expect([...ctx.workspaceIds]).toEqual(["ws1"]);
  });
});
