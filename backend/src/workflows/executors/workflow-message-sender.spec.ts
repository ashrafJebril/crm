import { WorkflowMessageSender } from "./workflow-message-sender";

describe("WorkflowMessageSender (the conversation's own channel)", () => {
  let prisma: { conversation: { findFirst: jest.Mock } };
  let channels: { forSend: jest.Mock };
  let zernio: { sendInDbConversation: jest.Mock };
  let whatsapp: { sendInConversation: jest.Mock };
  let instagram: { sendInConversation: jest.Mock };
  let facebook: { sendDirectMessage: jest.Mock };
  let sender: WorkflowMessageSender;
  const conv = (channel: string) => ({ id: "v1", channel, channelId: "ch1", externalId: null, contactId: "c1", contact: { id: "c1", externalId: "psid-1", phone: null, name: "Sara" } });

  beforeEach(() => {
    prisma = { conversation: { findFirst: jest.fn().mockResolvedValue(conv("whatsapp")) } };
    channels = { forSend: jest.fn().mockResolvedValue({ id: "ch1", provider: "zernio" }) };
    zernio = { sendInDbConversation: jest.fn().mockResolvedValue({ ok: true, id: "z1" }) };
    whatsapp = { sendInConversation: jest.fn().mockResolvedValue({ wamid: "w1" }) };
    instagram = { sendInConversation: jest.fn().mockResolvedValue({ mid: "i1" }) };
    facebook = { sendDirectMessage: jest.fn().mockResolvedValue({ message_id: "f1" }) };
    sender = new WorkflowMessageSender(prisma as never, zernio as never, channels as never, whatsapp as never, instagram as never, undefined, undefined, facebook as never);
  });

  it("Zernio channels go through Zernio", async () => {
    await expect(sender.sendText("ws1", "v1", "hi")).resolves.toEqual({ ok: true, id: "z1", channel: "whatsapp" });
    expect(zernio.sendInDbConversation).toHaveBeenCalledWith("ws1", "v1", "hi");
  });
  it("Meta WhatsApp goes through the WhatsApp service", async () => {
    channels.forSend.mockResolvedValue({ id: "ch1", provider: "meta" });
    await expect(sender.sendText("ws1", "v1", "hi")).resolves.toMatchObject({ id: "w1" });
    expect(whatsapp.sendInConversation).toHaveBeenCalledWith("ws1", "v1", "hi");
  });
  it("Meta Instagram and Messenger send as automated messages", async () => {
    channels.forSend.mockResolvedValue({ id: "ch1", provider: "meta" });
    prisma.conversation.findFirst.mockResolvedValue(conv("instagram"));
    await sender.sendText("ws1", "v1", "hi");
    expect(instagram.sendInConversation).toHaveBeenCalledWith("ws1", "v1", "hi", undefined, undefined, { automated: true });
    prisma.conversation.findFirst.mockResolvedValue(conv("facebook"));
    await expect(sender.sendText("ws1", "v1", "yo")).resolves.toMatchObject({ id: "f1", channel: "facebook" });
    expect(facebook.sendDirectMessage).toHaveBeenCalledWith("ws1", "psid-1", "yo", undefined, { automated: true });
  });
  it("a closed 24h window (409 from Meta) surfaces as an error the runner turns into a step failure", async () => {
    channels.forSend.mockResolvedValue({ id: "ch1", provider: "meta" });
    prisma.conversation.findFirst.mockResolvedValue(conv("instagram"));
    instagram.sendInConversation.mockRejectedValue(Object.assign(new Error("messaging.window_automation"), { status: 409 }));
    await expect(sender.sendText("ws1", "v1", "hi")).rejects.toThrow(/window_automation/);
  });
  it("a disconnected channel refuses (never another number)", async () => {
    channels.forSend.mockRejectedValue(new Error("channels.disconnected"));
    await expect(sender.sendText("ws1", "v1", "hi")).rejects.toThrow(/disconnected/);
    expect(zernio.sendInDbConversation).not.toHaveBeenCalled();
  });
  it("an unknown conversation or unsupported provider fails clearly", async () => {
    prisma.conversation.findFirst.mockResolvedValue(null);
    await expect(sender.sendText("ws1", "v1", "hi")).rejects.toThrow(/no longer exists/);
    prisma.conversation.findFirst.mockResolvedValue(conv("telegram"));
    channels.forSend.mockResolvedValue({ id: "ch1", provider: "telegram" });
    await expect(sender.sendText("ws1", "v1", "hi")).rejects.toThrow(/telegram/);
  });
  it("Telegram / web chat use the transport registry as automated messages", async () => {
    const transport = { provider: "telegram", sendText: jest.fn().mockResolvedValue({ providerMessageId: "tg1" }) };
    const prismaT = {
      conversation: { findFirst: jest.fn().mockResolvedValue(conv("telegram")), update: jest.fn().mockResolvedValue({}) },
      message: { create: jest.fn().mockResolvedValue({ id: "m1" }) },
    };
    channels.forSend.mockResolvedValue({ id: "ch1", provider: "telegram" });
    const s = new WorkflowMessageSender(prismaT as never, zernio as never, channels as never, undefined, undefined, { get: () => transport } as never, { emitToWorkspace: jest.fn() } as never);
    await expect(s.sendText("ws1", "v1", "hi")).resolves.toEqual({ ok: true, id: "m1", channel: "telegram" });
    expect(prismaT.message.create.mock.calls[0][0].data).toMatchObject({ from: "ai", body: "hi", agent: "workflow" });
    // An automated message never takes an AI thread over.
    expect(prismaT.conversation.update.mock.calls[0][0].data.aiPausedAt).toBeUndefined();
  });
  it("without the channel resolver (legacy wiring) falls back to Zernio", async () => {
    const s = new WorkflowMessageSender(prisma as never, zernio as never);
    await s.sendText("ws1", "v1", "hi");
    expect(zernio.sendInDbConversation).toHaveBeenCalledWith("ws1", "v1", "hi");
  });
});
