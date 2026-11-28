import { ZernioService } from "./zernio.service";
import { makeFakePrisma } from "../channels/test-prisma";

/** The customer sees "typing…" while the AI prepares a reply, and only then. */
function setup(opts: { ask?: () => Promise<unknown>; target?: "ok" | "fail" } = {}) {
  const prisma = makeFakePrisma({
    conversation: [{ id: "conv-1", workspaceId: "ws1", channel: "whatsapp", externalId: "zc-1", escalated: false, aiPausedAt: null }],
  });
  const order: string[] = [];
  const client = { sendTyping: jest.fn(async () => (order.push("typing"), true)) };
  const lAgent = {
    enabled: true,
    ask: jest.fn(opts.ask ?? (async () => (order.push("ask"), { answer: "أهلاً" }))),
  };
  const svc = new ZernioService(prisma, { emitToWorkspace: jest.fn() } as never, {} as never, client as never, {} as never, lAgent as never, {} as never);
  const internals = svc as unknown as Record<string, unknown>;
  internals.resolveZernioTarget = jest.fn(async () => {
    if (opts.target === "fail") throw new Error("not connected via Zernio");
    return { accountId: "acc-wa", zernioConvId: "zc-1", channelId: "ch-wa" };
  });
  const send = jest.fn(async () => (order.push("send"), { messageId: "m-reply" }));
  internals.sendInDbConversation = send;
  const reply = () => (internals.queueAgentReply as (...a: unknown[]) => void).call(svc, "ws1", "conv-1", "hi", null);
  return { client, order, reply, send };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("AI typing indicator", () => {
  afterEach(() => jest.useRealTimers());

  it("shows typing on the conversation's own account while the agent thinks, then stops before the reply", async () => {
    jest.useFakeTimers();
    let finish: (v: unknown) => void = () => undefined;
    const { client, order, reply, send } = setup({
      ask: () => new Promise((r) => (finish = (v) => (order.push("ask"), r(v)))),
    });
    reply();
    await flush();
    expect(client.sendTyping).toHaveBeenCalledWith("zc-1", "acc-wa");
    finish({ answer: "أهلاً" });
    await flush();
    expect(order).toEqual(["typing", "ask", "send"]);
    expect(send).toHaveBeenCalled();
    jest.advanceTimersByTime(60_000);
    await flush();
    expect(client.sendTyping).toHaveBeenCalledTimes(1);
  });

  it("a typing call still in flight lands before the reply", async () => {
    jest.useFakeTimers();
    let typed: (v: boolean) => void = () => undefined;
    let finish: (v: unknown) => void = () => undefined;
    const { client, order, reply } = setup({ ask: () => new Promise((r) => (finish = r)) });
    client.sendTyping.mockImplementationOnce(() => new Promise<boolean>((r) => (typed = (v) => (order.push("typing"), r(v)))));
    reply();
    await flush();
    expect(client.sendTyping).toHaveBeenCalledTimes(1); // sent, Zernio hasn't answered yet
    finish({ answer: "hi" });
    await flush();
    expect(order).not.toContain("send");
    typed(true);
    await flush();
    expect(order[order.length - 1]).toBe("send");
  });

  it("keeps it up while a slow turn runs", async () => {
    jest.useFakeTimers();
    let finish: (v: unknown) => void = () => undefined;
    const { client, reply } = setup({ ask: () => new Promise((r) => (finish = r)) });
    reply();
    await flush();
    for (let i = 0; i < 2; i++) {
      jest.advanceTimersByTime(ZernioService.TYPING_REFRESH_MS);
      await flush();
    }
    expect(client.sendTyping).toHaveBeenCalledTimes(3);
    finish({ answer: "done" });
    await flush();
    jest.advanceTimersByTime(ZernioService.TYPING_REFRESH_MS * 3);
    await flush();
    expect(client.sendTyping).toHaveBeenCalledTimes(3);
  });

  it("a thread typing can't reach still gets its reply", async () => {
    const { client, send, reply } = setup({ target: "fail" });
    reply();
    await flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(client.sendTyping).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalled();
  });
});
