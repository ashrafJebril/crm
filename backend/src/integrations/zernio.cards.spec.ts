import { ZernioService } from "./zernio.service";
import { makeFakePrisma } from "../channels/test-prisma";
import { cardSenders, cardText, hasButtonLine, tapOf, tappedTheirCard } from "./zernio-cards";

/**
 * Instagram cards ("template" attachments) and the taps that answer them.
 *
 * Observed live 2026-11-30: our Instagram account walked another account's
 * button funnel. Every card was stored as "[template]" and every tap as a
 * message from the customer, so the thread read as five unreadable bubbles
 * and four things "they" never said, and sat in "Needs reply".
 *
 * The shapes below are the ones GET /inbox/conversations/{id}/messages
 * returned for that thread.
 */

const cardAtt = (title: string, button: Record<string, unknown>) => ({
  type: "template",
  payload: { generic: { elements: [{ title, buttons: [button] }] } },
});
const emptyCard = { type: "template", payload: { generic: { elements: [] } } };

const zThread = () => [
  {
    id: "z1",
    direction: "incoming",
    message: "",
    sentAt: "2026-11-28T13:54:18.554Z",
    attachments: [cardAtt("Welcome 🫡\n\nTap below for the link", { type: "postback", title: "Send link", payload: "ACT::1" })],
  },
  {
    id: "z2",
    direction: "incoming",
    message: "Send link",
    sentAt: "2026-11-28T13:54:28.077Z",
    attachments: [],
    metadata: { postbackTitle: "Send link", postbackPayload: "ACT::1" },
  },
  {
    id: "z3",
    direction: "incoming",
    message: "",
    sentAt: "2026-11-28T13:54:30.584Z",
    attachments: [cardAtt("Here is the guide", { type: "open_url", title: "Full guide", url: "https://example.com/guide" })],
  },
];

describe("cardText", () => {
  it("renders a card's words and one line per button", () => {
    expect(cardText(zThread()[0].attachments[0])).toBe("Welcome 🫡\n\nTap below for the link\n🔘 Send link");
    expect(cardText(zThread()[2].attachments[0])).toBe("Here is the guide\n🔗 Full guide https://example.com/guide");
  });

  it("keeps the subtitle and separates several elements", () => {
    const att = {
      type: "template",
      payload: {
        generic: {
          elements: [
            { title: "A", subtitle: "a2", buttons: [{ type: "postback", title: "One", payload: "p1" }] },
            { title: "B" },
          ],
        },
      },
    };
    expect(cardText(att)).toBe("A\na2\n🔘 One\n\nB");
  });

  it("has nothing to say for an empty card or another attachment", () => {
    expect(cardText(emptyCard)).toBe("");
    expect(cardText({ type: "image", payload: { generic: { elements: [{ title: "x" }] } } })).toBe("");
    expect(cardText({ type: "template", payload: null })).toBe("");
    expect(cardText(undefined)).toBe("");
  });

  it("never renders a non-http link", () => {
    const att = cardAtt("t", { type: "open_url", title: "Go", url: "javascript:alert(1)" });
    expect(cardText(att)).toBe("t\n🔘 Go");
  });
});

describe("taps", () => {
  it("reads a tap from the message's or the event's metadata", () => {
    expect(tapOf({ postbackTitle: "Send link", postbackPayload: "ACT::1" })).toEqual({ title: "Send link", payload: "ACT::1" });
    expect(tapOf(null, { buttonPayload: "b" })).toEqual({ title: null, payload: "b" });
    expect(tapOf({ quotedMessageId: "q" })).toBeNull();
    expect(tapOf(undefined, null)).toBeNull();
  });

  it("a tap on their card is ours; a tap on our card is theirs", () => {
    const [card, tap] = zThread();
    expect(tappedTheirCard(tap, cardSenders([card, tap]))).toBe(true);
    expect(tappedTheirCard(tap, cardSenders([{ ...card, direction: "outgoing" }, tap]))).toBe(false);
    // No card in sight: Zernio's direction stands.
    expect(tappedTheirCard(tap, cardSenders([tap]))).toBe(false);
    // An ordinary message is never a tap.
    expect(tappedTheirCard({ direction: "incoming" }, cardSenders([card]))).toBe(false);
  });

  it("matches a button by its whole line only", () => {
    expect(hasButtonLine("hi\n🔘 Done 🚀", "Done 🚀")).toBe(true);
    expect(hasButtonLine("hi\n🔘 Done 🚀", "Done")).toBe(false);
    expect(hasButtonLine("Done", "Done")).toBe(false);
  });
});

// ── the history import ────────────────────────────────────────────────────

const igChannel = {
  id: "ch-ig",
  workspaceId: "ws1",
  kind: "instagram",
  provider: "zernio",
  externalId: "acc-ig",
  displayName: "kewy_ai",
  status: "active",
  isDefault: true,
  integrationId: null,
  secretsEnc: null,
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
};
const contact = { id: "c1", workspaceId: "ws1", name: "Funnel", externalSource: "instagram", externalId: "ig-user-1" };
const conv = {
  id: "cv1",
  workspaceId: "ws1",
  contactId: "c1",
  channel: "instagram",
  channelId: "ch-ig",
  externalId: "zc-1",
  preview: "[template]",
  lastFrom: "them",
  lastAt: "2d",
  unread: 0,
  updatedAt: new Date("2026-01-01"),
};

function build(prisma: ReturnType<typeof makeFakePrisma>, messages: unknown[] = zThread()) {
  const client = { isConfigured: () => true, getMessages: jest.fn(async () => messages), downloadMedia: jest.fn() };
  const svc = new ZernioService(
    prisma,
    { emitToWorkspace: jest.fn() } as never,
    {} as never,
    client as never,
    { onInboundMessage: jest.fn(async () => {}), onOutboundReply: jest.fn(async () => {}) } as never,
    { enabled: false } as never,
    { isConfigured: () => false } as never,
  );
  return { svc, client };
}

const rows = (prisma: ReturnType<typeof makeFakePrisma>) =>
  [...prisma.db.message]
    .sort((a: { createdAt: Date }, b: { createdAt: Date }) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((m: { body: string; from: string }) => ({ from: m.from, body: m.body }));

const fixed = [
  { from: "them", body: "Welcome 🫡\n\nTap below for the link\n🔘 Send link" },
  { from: "human", body: "Send link" },
  { from: "them", body: "Here is the guide\n🔗 Full guide https://example.com/guide" },
];

describe("importing a thread with cards", () => {
  it("stores the card's content and files our tap as ours", async () => {
    const prisma = makeFakePrisma({ channel: [igChannel], contact: [contact], conversation: [conv], message: [] });
    const res = await build(prisma).svc.importConversationMessages("ws1", "cv1", "zc-1", "acc-ig", "instagram");
    expect(res).toMatchObject({ inserted: 3, repaired: 0 });
    expect(rows(prisma)).toEqual(fixed);
  });

  it("repairs rows a webhook stored the old way, without duplicating them", async () => {
    const old = (id: string, body: string, at: string) => ({
      id, workspaceId: "ws1", conversationId: "cv1", from: "them", body, metaMessageId: `internal-${id}`, createdAt: new Date(at),
    });
    const prisma = makeFakePrisma({
      channel: [igChannel],
      contact: [contact],
      conversation: [conv],
      message: [
        old("a", "[template]", "2026-11-28T13:54:19Z"),
        old("b", "Send link", "2026-11-28T13:54:29Z"),
        old("c", "[template]", "2026-11-28T13:54:31Z"),
      ],
    });
    const { svc } = build(prisma);
    const res = await svc.importConversationMessages("ws1", "cv1", "zc-1", "acc-ig", "instagram");
    expect(res).toMatchObject({ inserted: 0, repaired: 3 });
    expect(rows(prisma)).toEqual(fixed);
    expect(prisma.db.conversation[0].preview).toBe(fixed[2].body.slice(0, 140));

    // A second run finds nothing left to do.
    const again = await svc.importConversationMessages("ws1", "cv1", "zc-1", "acc-ig", "instagram");
    expect(again).toMatchObject({ inserted: 0, repaired: 0 });
    expect(rows(prisma)).toEqual(fixed);
  });

  it("repairs rows an earlier import stored under the same ids", async () => {
    const old = (mid: string, body: string, at: string) => ({
      id: `r-${mid}`, workspaceId: "ws1", conversationId: "cv1", from: "them", body, metaMessageId: mid, createdAt: new Date(at),
    });
    const prisma = makeFakePrisma({
      channel: [igChannel],
      contact: [contact],
      conversation: [conv],
      message: [
        old("z1", "[template]", "2026-11-28T13:54:18.554Z"),
        old("z2", "Send link", "2026-11-28T13:54:28.077Z"),
        old("z3", "[template]", "2026-11-28T13:54:30.584Z"),
      ],
    });
    const res = await build(prisma).svc.importConversationMessages("ws1", "cv1", "zc-1", "acc-ig", "instagram");
    expect(res).toMatchObject({ inserted: 0, repaired: 3 });
    expect(rows(prisma)).toEqual(fixed);
  });

  it("leaves an empty card as its placeholder and a held row's own text alone", async () => {
    const prisma = makeFakePrisma({
      channel: [igChannel],
      contact: [contact],
      conversation: [conv],
      message: [
        { id: "kept", workspaceId: "ws1", conversationId: "cv1", from: "ai", body: "our own wording", metaMessageId: "o1", createdAt: new Date("2026-11-28T13:00:00Z") },
      ],
    });
    const msgs = [
      { id: "o1", direction: "outgoing", message: "what Zernio holds", sentAt: "2026-11-28T13:00:00Z" },
      { id: "e1", direction: "incoming", message: "", sentAt: "2026-11-28T13:01:00Z", attachments: [emptyCard] },
    ];
    const res = await build(prisma, msgs).svc.importConversationMessages("ws1", "cv1", "zc-1", "acc-ig", "instagram");
    expect(res).toMatchObject({ inserted: 1, repaired: 0 });
    expect(rows(prisma)).toEqual([
      { from: "ai", body: "our own wording" },
      { from: "them", body: "[template]" },
    ]);
  });
});

// ── the webhook ───────────────────────────────────────────────────────────

const evt = (message: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  event: "message.received",
  conversation: { id: "zc-1", participantId: "ig-user-1", participantName: "Funnel" },
  account: { accountId: "acc-ig", platform: "instagram" },
  message: { platform: "instagram", direction: "incoming", sender: { id: "ig-user-1" }, ...message },
  ...over,
});

describe("a card and its tap arriving by webhook", () => {
  it("stores the card's content, then files our tap as ours and leaves the thread read", async () => {
    const prisma = makeFakePrisma({ channel: [igChannel] });
    const { svc, client } = build(prisma);
    await svc.handleEvent(evt({ id: "w1", attachments: zThread()[0].attachments }));
    await svc.handleEvent(evt({ id: "w2", text: "Send link" }, { metadata: { postbackTitle: "Send link", postbackPayload: "ACT::1" } }));
    expect(rows(prisma)).toEqual(fixed.slice(0, 2));
    expect(client.getMessages).not.toHaveBeenCalled();
    // Our own tap is not something waiting for an answer.
    expect(prisma.db.conversation[0]).toMatchObject({ unread: 1, lastFrom: "human" });
  });

  it("recognises the tap with no metadata, from the card they sent last", async () => {
    const prisma = makeFakePrisma({ channel: [igChannel] });
    const { svc } = build(prisma);
    await svc.handleEvent(evt({ id: "w1", attachments: zThread()[0].attachments }));
    await svc.handleEvent(evt({ id: "w2", text: "Send link" }));
    expect(rows(prisma)).toEqual(fixed.slice(0, 2));
  });

  it("reads the card from Zernio when the webhook delivers it empty", async () => {
    const prisma = makeFakePrisma({ channel: [igChannel] });
    const { svc, client } = build(prisma);
    await svc.handleEvent(evt({ id: "w1", platformMessageId: "z1", attachments: [{ type: "template" }] }));
    expect(client.getMessages).toHaveBeenCalledWith("zc-1", "acc-ig");
    expect(rows(prisma)).toEqual(fixed.slice(0, 1));
  });

  it("keeps the placeholder for a card with nothing in it anywhere", async () => {
    const prisma = makeFakePrisma({ channel: [igChannel] });
    const { svc } = build(prisma, [{ id: "z9", direction: "incoming", message: "", attachments: [emptyCard] }]);
    await svc.handleEvent(evt({ id: "w1", platformMessageId: "z9", attachments: [emptyCard] }));
    expect(rows(prisma)).toEqual([{ from: "them", body: "[template]" }]);
  });

  it("a customer's own short message is still theirs", async () => {
    const prisma = makeFakePrisma({ channel: [igChannel] });
    const { svc } = build(prisma);
    // Real messages are seconds apart; keep the stored times distinct here too.
    const tick = () => new Promise((r) => setTimeout(r, 5));
    await svc.handleEvent(evt({ id: "w1", attachments: zThread()[0].attachments }));
    await tick();
    await svc.handleEvent(evt({ id: "w2", text: "thanks" }));
    await tick();
    // "Send link" typed after they said something else is no longer a tap on their last message.
    await svc.handleEvent(evt({ id: "w3", text: "Send link" }));
    expect(rows(prisma).map((r) => r.from)).toEqual(["them", "them", "them"]);
  });

  describe("with the AI on for the thread", () => {
    const flush = () => new Promise((r) => setTimeout(r, 0));

    function aiWorld(agent: "l" | "bridge") {
      const prisma = makeFakePrisma({
        channel: [igChannel],
        contact: [contact],
        conversation: [{ ...conv, aiEnabled: true, aiPausedAt: null, escalated: false }],
        message: [],
      });
      const notifyInbound = jest.fn(async () => {});
      const svc = new ZernioService(
        prisma,
        { emitToWorkspace: jest.fn() } as never,
        {} as never,
        { isConfigured: () => true, getMessages: jest.fn(async () => []), downloadMedia: jest.fn() } as never,
        { onInboundMessage: jest.fn(async () => {}), onOutboundReply: jest.fn(async () => {}) } as never,
        { enabled: agent === "l" } as never,
        { isConfigured: () => agent === "bridge", notifyInbound } as never,
      );
      const queueAgentReply = jest.fn();
      (svc as unknown as { queueAgentReply: unknown }).queueAgentReply = queueAgentReply;
      return { svc, queueAgentReply, notifyInbound };
    }

    it.each(["l", "bridge"] as const)("the %s agent does not answer a card, full or empty", async (agent) => {
      const { svc, queueAgentReply, notifyInbound } = aiWorld(agent);
      await svc.handleEvent(evt({ id: "w1", attachments: zThread()[0].attachments }));
      await svc.handleEvent(evt({ id: "w2", attachments: [emptyCard] }));
      await flush();
      expect(queueAgentReply).not.toHaveBeenCalled();
      expect(notifyInbound).not.toHaveBeenCalled();
    });

    it.each(["l", "bridge"] as const)("the %s agent still answers what a person writes", async (agent) => {
      const { svc, queueAgentReply, notifyInbound } = aiWorld(agent);
      await svc.handleEvent(evt({ id: "w1", text: "how much is it?" }));
      await flush();
      expect(queueAgentReply.mock.calls.length + notifyInbound.mock.calls.length).toBe(1);
    });
  });

  it("a customer's tap on a card WE sent stays theirs", async () => {
    const prisma = makeFakePrisma({ channel: [igChannel] });
    const { svc } = build(prisma);
    await svc.handleEvent(evt({ id: "w1", direction: "outgoing", sentVia: "workflow", attachments: zThread()[0].attachments }));
    await svc.handleEvent(evt({ id: "w2", text: "Send link" }, { metadata: { postbackTitle: "Send link", postbackPayload: "ACT::1" } }));
    expect(rows(prisma).map((r) => r.from)).toEqual(["human", "them"]);
  });
});
