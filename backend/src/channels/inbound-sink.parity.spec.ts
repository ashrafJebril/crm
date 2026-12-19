import { InboundSinkService } from "./inbound-sink.service";
import { WORKFLOW_TRIGGER_EVENT } from "../workflows/workflow-events";
import { makeFakePrisma } from "./test-prisma";

/** respond.io parity: session state + blocked contacts on the Telegram / web chat inbound path. */
const channel = {
  id: "T",
  workspaceId: "ws1",
  kind: "telegram",
  provider: "telegram",
  externalId: "bot",
  displayName: "Bot",
  status: "active",
  isDefault: true,
  integrationId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};
const input = (over: Record<string, unknown> = {}) => ({
  workspaceId: "ws1",
  channel: channel as never,
  externalSource: "telegram",
  externalId: "chat-1",
  contactName: "Sara",
  text: "hello",
  providerMessageId: "tg:T:1",
  at: new Date("2026-11-09T10:00:00Z"),
  ...over,
});

function build(seed: Record<string, unknown[]> = {}, blocked = false) {
  const prisma = makeFakePrisma({ channel: [{ ...channel }], ...seed } as never);
  const realtime = { emitToWorkspace: jest.fn() };
  const pipeline = { onInboundMessage: jest.fn(async () => {}) };
  const events = { emit: jest.fn() };
  const attributor = { onInbound: jest.fn(async () => {}) };
  const state = { onInbound: jest.fn(async () => ({ blocked })) };
  const svc = new InboundSinkService(prisma, realtime as never, pipeline as never, events as never, attributor as never, state as never);
  const autoReply = jest.fn();
  svc.registerAutoReply(autoReply);
  return { prisma, svc, pipeline, events, state, autoReply };
}

describe("InboundSinkService parity hooks", () => {
  it("calls onInbound after the message is stored (created on the first message, then not)", async () => {
    const t = build();
    const a = await t.svc.record(input());
    expect(t.state.onInbound).toHaveBeenCalledWith("ws1", a.conversationId, {
      created: true,
      source: "contact",
      messageId: a.messageId,
      firstMessage: "hello",
    });
    const b = await t.svc.record(input({ providerMessageId: "tg:T:2", text: "again" }));
    expect(t.state.onInbound).toHaveBeenLastCalledWith("ws1", b.conversationId, {
      created: false,
      source: "contact",
      messageId: b.messageId,
      firstMessage: null,
    });
    expect(t.autoReply).toHaveBeenCalledTimes(2);
  });

  it("web chat opens with source widget", async () => {
    const t = build();
    await t.svc.record(input({ channel: { ...channel, kind: "webchat" } }));
    expect((t.state.onInbound.mock.calls[0] as unknown[])[2]).toMatchObject({ source: "widget" });
  });

  it("blocked (onInbound says so): no pipeline, no workflow trigger, no AI reply", async () => {
    const t = build({}, true);
    const res = await t.svc.record(input());
    expect(res.duplicate).toBe(false);
    expect(t.pipeline.onInboundMessage).not.toHaveBeenCalled();
    expect(t.events.emit.mock.calls.filter((c) => c[0] === WORKFLOW_TRIGGER_EVENT)).toEqual([]);
    expect(t.autoReply).not.toHaveBeenCalled();
    expect(t.prisma.db.message).toHaveLength(1); // still stored
  });

  it("a blocked contact (blockedAt) adds no unread, even without the state service", async () => {
    const t = build({
      contact: [{ id: "k1", workspaceId: "ws1", name: "Sara", externalSource: "telegram", externalId: "chat-1", lifecycle: "lead", blockedAt: new Date() }],
      conversation: [{ id: "c1", workspaceId: "ws1", contactId: "k1", channelId: "T", channel: "telegram", unread: 2, updatedAt: new Date() }],
    });
    const svc = new InboundSinkService(t.prisma, { emitToWorkspace: jest.fn() } as never, t.pipeline as never, t.events as never, { onInbound: jest.fn() } as never);
    svc.registerAutoReply(t.autoReply);
    await svc.record(input());
    expect(t.prisma.db.conversation[0].unread).toBe(2);
    expect(t.autoReply).not.toHaveBeenCalled();
    expect(t.pipeline.onInboundMessage).not.toHaveBeenCalled();
  });
});
