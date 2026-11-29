import { AiBridgeService } from "./ai-bridge.service";
import { ZernioService } from "./zernio.service";
import { PrismaService } from "../prisma/prisma.service";
import { RealtimeService } from "../realtime/realtime.service";
import { MediaService } from "../media/media.service";
import { ZernioClient } from "./zernio.client";

/**
 * Caption handling on media sends.
 *
 * Instagram and Messenger DMs carry one body shape per message — text OR an
 * attachment — so a caption is impossible there: handing Zernio both in a
 * single call delivered the image and silently dropped the text (reported
 * 2026-08-20). Those channels must split into two sends. WhatsApp supports
 * media captions, so it must keep the single call.
 */
describe("ZernioService.sendInDbConversation — text + attachment", () => {
  const workspaceId = "ws1";

  const build = (channel: string) => {
    const prisma = {
      conversation: {
        findFirst: jest.fn().mockResolvedValue({
          id: "conv-db",
          channel,
          externalId: "z-conv",
          contactId: "c1",
          contact: { externalId: "p1" },
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      integration: {
        findFirst: jest.fn().mockResolvedValue({ pageId: "acc1", platform: channel }),
      },
      // SP-19: the account comes from the thread's channel (mirrored legacy row).
      channel: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ch1", workspaceId, kind: channel, provider: "zernio", externalId: "acc1", status: "active", isDefault: true, integrationId: "i1" },
        ]),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      message: { create: jest.fn().mockResolvedValue({}) },
    };
    const client = {
      sendMessage: jest.fn().mockResolvedValue({ id: "m1" }),
    };
    const media = {
      get: jest.fn().mockResolvedValue({ mimeType: "image/png", storageKind: "spaces" }),
      resolveExternalUrl: jest.fn().mockResolvedValue("https://spaces.example/img.png"),
    };
    const svc = new ZernioService(
      prisma as unknown as PrismaService,
      { emitToWorkspace: jest.fn() } as unknown as RealtimeService,
      media as unknown as MediaService,
      client as unknown as ZernioClient,
      { onInboundMessage: jest.fn(), onOutboundReply: jest.fn() } as never,
      // Auto-reply is opt-in per conversation and off in these fixtures, so
      // the agent is never consulted; a stub that would fail loudly if it were.
      { ask: jest.fn().mockResolvedValue(null) } as never,
      { isConfigured: () => false, notifyInbound: jest.fn() } as unknown as AiBridgeService,
    );
    return { svc, client, prisma, media };
  };

  it("stores l's message id on an AI message only", async () => {
    const { svc, prisma } = build("facebook");
    await svc.sendInDbConversation(workspaceId, "conv-db", "hi", undefined, undefined, "ai", undefined, undefined, { lMessageId: "m-4" });
    expect(prisma.message.create.mock.calls[0][0].data).toEqual(expect.objectContaining({ from: "ai", lMessageId: "m-4" }));
    await svc.sendInDbConversation(workspaceId, "conv-db", "hi", undefined, undefined, "ai");
    expect(prisma.message.create.mock.calls[1][0].data).toEqual(expect.objectContaining({ lMessageId: null }));
    await svc.sendInDbConversation(workspaceId, "conv-db", "hi", undefined, undefined, "human", undefined, undefined, { lMessageId: "m-4" });
    expect(prisma.message.create.mock.calls[2][0].data).not.toHaveProperty("lMessageId");
  });

  it("splits image and caption into two sends on Instagram", async () => {
    const { svc, client } = build("instagram");
    await svc.sendInDbConversation(workspaceId, "conv-db", "هاد الشعار ؟", "media-1");

    expect(client.sendMessage).toHaveBeenCalledTimes(2);
    // First: the image with no text.
    expect(client.sendMessage.mock.calls[0]).toEqual([
      "z-conv",
      "acc1",
      "",
      { url: "https://spaces.example/img.png", type: "image" },
    ]);
    // Second: the text as its own message, no attachment.
    expect(client.sendMessage.mock.calls[1]).toEqual(["z-conv", "acc1", "هاد الشعار ؟"]);
  });

  it("keeps one captioned send on WhatsApp", async () => {
    const { svc, client } = build("whatsapp");
    await svc.sendInDbConversation(workspaceId, "conv-db", "هاد الشعار ؟", "media-1");

    expect(client.sendMessage).toHaveBeenCalledTimes(1);
    expect(client.sendMessage.mock.calls[0]).toEqual([
      "z-conv",
      "acc1",
      "هاد الشعار ؟",
      { url: "https://spaces.example/img.png", type: "image" },
    ]);
  });

  it("sends once for an image with no caption", async () => {
    const { svc, client } = build("instagram");
    await svc.sendInDbConversation(workspaceId, "conv-db", "", "media-1");
    expect(client.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("sends once for text with no image", async () => {
    const { svc, client } = build("instagram");
    await svc.sendInDbConversation(workspaceId, "conv-db", "just text");
    expect(client.sendMessage).toHaveBeenCalledTimes(1);
    expect(client.sendMessage.mock.calls[0][3]).toBeUndefined();
  });

  it("stores one DB message carrying both the caption and the media id", async () => {
    const { svc, prisma } = build("instagram");
    await svc.sendInDbConversation(workspaceId, "conv-db", "هاد الشعار ؟", "media-1");
    expect(prisma.message.create).toHaveBeenCalledTimes(1);
    const data = prisma.message.create.mock.calls[0][0].data;
    expect(data.body).toBe("هاد الشعار ؟");
    expect(data.attach).toBe("media-1");
  });

  it("tags the stored message and conversation 'ai' when sending on the agent's behalf", async () => {
    const { svc, prisma } = build("whatsapp");
    await svc.sendInDbConversation(workspaceId, "conv-db", "hi there", undefined, undefined, "ai");

    expect(prisma.message.create).toHaveBeenCalledTimes(1);
    expect(prisma.message.create.mock.calls[0][0].data.from).toBe("ai");
    expect(prisma.conversation.update.mock.calls[0][0].data.lastFrom).toBe("ai");
  });

  it("defaults to tagging the stored message 'human'", async () => {
    const { svc, prisma } = build("whatsapp");
    await svc.sendInDbConversation(workspaceId, "conv-db", "hi there");

    expect(prisma.message.create.mock.calls[0][0].data.from).toBe("human");
    expect(prisma.conversation.update.mock.calls[0][0].data.lastFrom).toBe("human");
  });

  it("sends an externally-hosted image directly, without resolving a mediaId", async () => {
    const { svc, client, media } = build("whatsapp");
    await svc.sendInDbConversation(
      workspaceId, "conv-db", "here you go", undefined, undefined, "ai",
      { url: "https://cdn.example.com/pic.png", type: "image" },
    );

    expect(media.get).not.toHaveBeenCalled();
    expect(client.sendMessage).toHaveBeenCalledTimes(1);
    expect(client.sendMessage.mock.calls[0]).toEqual([
      "z-conv",
      "acc1",
      "here you go",
      { url: "https://cdn.example.com/pic.png", type: "image" },
    ]);
  });

  it("stores the external image url directly in attach, not a mediaId", async () => {
    const { svc, prisma } = build("whatsapp");
    await svc.sendInDbConversation(
      workspaceId, "conv-db", "here you go", undefined, undefined, "ai",
      { url: "https://cdn.example.com/pic.png", type: "image" },
    );

    expect(prisma.message.create.mock.calls[0][0].data.attach).toBe(
      "https://cdn.example.com/pic.png",
    );
  });

  it("still splits an externally-hosted image and caption on Instagram", async () => {
    const { svc, client } = build("instagram");
    await svc.sendInDbConversation(
      workspaceId, "conv-db", "caption text", undefined, undefined, "ai",
      { url: "https://cdn.example.com/pic.png", type: "image" },
    );

    expect(client.sendMessage).toHaveBeenCalledTimes(2);
    expect(client.sendMessage.mock.calls[0]).toEqual([
      "z-conv", "acc1", "", { url: "https://cdn.example.com/pic.png", type: "image" },
    ]);
    expect(client.sendMessage.mock.calls[1]).toEqual(["z-conv", "acc1", "caption text"]);
  });
});
