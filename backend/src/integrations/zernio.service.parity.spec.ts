import { ZernioService } from "./zernio.service";

/** respond.io parity: session hooks on the Zernio inbound/outbound paths. */
const WS = "ws-1";
const CONV = "conv-1";
const inbound = {
  type: "message.received",
  account: { accountId: "page-1", platform: "facebook" },
  conversation: { id: "z-conv-1", participantId: "psid-1", participantName: "Ada" },
  message: { id: "m-1", text: "Hello", platform: "facebook" },
};

function build(opts: { blockedAt?: Date | null; stateBlocked?: boolean; conversation?: Record<string, unknown> | null } = {}) {
  const prisma: any = {
    integration: { findFirst: jest.fn().mockResolvedValue({ workspaceId: WS, platform: "facebook", pageId: "page-1" }) },
    channel: {
      findMany: jest.fn().mockResolvedValue([
        { id: "ch1", workspaceId: WS, kind: "facebook", provider: "zernio", externalId: "page-1", status: "active", integrationId: "i1" },
      ]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    message: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: "m-db" }) },
    contact: {
      upsert: jest.fn().mockResolvedValue({ id: "contact-1", phone: "1", name: "Ada", blockedAt: opts.blockedAt ?? null }),
      update: jest.fn(),
    },
    conversation: {
      findFirst: jest.fn().mockResolvedValue(
        opts.conversation === undefined ? { id: CONV, aiEnabled: true, channel: "facebook", contactId: "contact-1" } : opts.conversation,
      ),
      create: jest.fn().mockResolvedValue({ id: "new-conv", aiEnabled: true, channel: "facebook", contactId: "contact-1" }),
      update: jest.fn().mockResolvedValue({}),
    },
    workspace: { findUnique: jest.fn().mockResolvedValue(null) },
    agentSettings: { findUnique: jest.fn().mockResolvedValue(null) },
  };
  const pipeline = { onInboundMessage: jest.fn(), onOutboundReply: jest.fn() };
  const events = { emit: jest.fn() };
  const lAgent = { ask: jest.fn().mockResolvedValue({ answer: "hi" }), enabled: true };
  const state = {
    onInbound: jest.fn().mockResolvedValue({ blocked: opts.stateBlocked === true }),
    onStaffOutbound: jest.fn(),
  };
  const ctorArgs: unknown[] = [
    prisma,
    { emitToWorkspace: jest.fn() },
    {},
    {},
    pipeline,
    lAgent,
    { isConfigured: () => false, notifyInbound: jest.fn() },
    events,
    { isLocked: jest.fn(async () => false) },
  ];
  // Optional params up to convState (positions 9..16 undefined).
  while (ctorArgs.length < 17) ctorArgs.push(undefined);
  ctorArgs.push(state);
  const svc = new (ZernioService as unknown as new (...a: unknown[]) => ZernioService)(...ctorArgs);
  const queue = jest.spyOn(svc as never as { queueAgentReply: () => void }, "queueAgentReply").mockImplementation(() => undefined);
  return { svc, prisma, pipeline, events, state, queue };
}

describe("ZernioService parity hooks", () => {
  afterEach(() => jest.restoreAllMocks());

  it("calls onInbound after storing a customer message (existing conversation)", async () => {
    const t = build();
    await t.svc.handleEvent(inbound as never);
    expect(t.state.onInbound).toHaveBeenCalledWith(WS, CONV, { created: false, source: "contact", messageId: "m-db", firstMessage: null });
    expect(t.pipeline.onInboundMessage).toHaveBeenCalled();
    expect(t.queue).toHaveBeenCalled();
  });

  it("a new conversation is created:true with the first message", async () => {
    const t = build({ conversation: null });
    await t.svc.handleEvent(inbound as never);
    expect(t.state.onInbound).toHaveBeenCalledWith(WS, "new-conv", { created: true, source: "contact", messageId: "m-db", firstMessage: "Hello" });
  });

  it("blocked: no unread bump, no automation, no workflow trigger, no AI reply", async () => {
    const t = build({ blockedAt: new Date() });
    await t.svc.handleEvent(inbound as never);
    const upd = t.prisma.conversation.update.mock.calls[0][0].data;
    expect(upd.unread).toBeUndefined();
    expect(t.pipeline.onInboundMessage).not.toHaveBeenCalled();
    expect(t.events.emit).not.toHaveBeenCalledWith("workflow.trigger", expect.anything());
    expect(t.events.emit.mock.calls.filter((c) => (c[1] as { triggerType?: string })?.triggerType === "message_received")).toEqual([]);
    expect(t.queue).not.toHaveBeenCalled();
  });

  it("blocked as reported by onInbound also skips everything", async () => {
    const t = build({ stateBlocked: true });
    await t.svc.handleEvent(inbound as never);
    expect(t.pipeline.onInboundMessage).not.toHaveBeenCalled();
    expect(t.queue).not.toHaveBeenCalled();
  });

  it("a reply typed in the phone app anchors the auto-close timer; an automation's DM does not", async () => {
    const typed = build();
    await typed.svc.handleEvent({ ...inbound, message: { ...inbound.message, id: "m-2", direction: "outgoing" } } as never);
    expect(typed.state.onStaffOutbound).toHaveBeenCalledWith(WS, CONV, {});
    expect(typed.state.onInbound).not.toHaveBeenCalled();
    const auto = build();
    await auto.svc.handleEvent({ ...inbound, message: { ...inbound.message, id: "m-3", direction: "outgoing", automationId: "a1" } } as never);
    expect(auto.state.onStaffOutbound).not.toHaveBeenCalled();
  });
});
