import {
  computeMessagingWindow,
  decideSendPolicy,
  HUMAN_AGENT_MS,
  lastInboundOf,
  policyFields,
  windowRefusal,
  WINDOW_MS,
} from "./messaging-window";

const NOW = new Date("2026-12-19T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const H = 60 * 60 * 1000;

describe("computeMessagingWindow", () => {
  describe("whatsapp", () => {
    it("is template-only with no customer message", () => {
      expect(computeMessagingWindow("whatsapp", null, NOW)).toEqual({ state: "template_only", expiresAt: null, humanAgentUntil: null });
    });
    it("is open inside 24h with its expiry", () => {
      const w = computeMessagingWindow("whatsapp", ago(23 * H), NOW);
      expect(w.state).toBe("open");
      expect(w.expiresAt).toBe(new Date(ago(23 * H).getTime() + WINDOW_MS).toISOString());
      expect(w.humanAgentUntil).toBeNull();
    });
    it("closes exactly at 24h (boundary) and stays template-only after", () => {
      expect(computeMessagingWindow("whatsapp", ago(WINDOW_MS - 1), NOW).state).toBe("open");
      expect(computeMessagingWindow("whatsapp", ago(WINDOW_MS), NOW).state).toBe("template_only");
      expect(computeMessagingWindow("whatsapp", ago(10 * 24 * H), NOW).state).toBe("template_only");
    });
    it("accepts an ISO string", () => {
      expect(computeMessagingWindow("whatsapp", ago(H).toISOString(), NOW).state).toBe("open");
    });
  });

  describe.each(["facebook", "instagram", "messenger"])("%s", (ch) => {
    it("is closed with no customer message", () => {
      expect(computeMessagingWindow(ch, null, NOW)).toEqual({ state: "closed", expiresAt: null, humanAgentUntil: null });
    });
    it("is open inside 24h, with both deadlines", () => {
      const last = ago(2 * H);
      const w = computeMessagingWindow(ch, last, NOW);
      expect(w).toEqual({
        state: "open",
        expiresAt: new Date(last.getTime() + WINDOW_MS).toISOString(),
        humanAgentUntil: new Date(last.getTime() + HUMAN_AGENT_MS).toISOString(),
      });
    });
    it("is human_agent from 24h until just before 7d", () => {
      expect(computeMessagingWindow(ch, ago(WINDOW_MS - 1), NOW).state).toBe("open");
      expect(computeMessagingWindow(ch, ago(WINDOW_MS), NOW).state).toBe("human_agent");
      expect(computeMessagingWindow(ch, ago(3 * 24 * H), NOW).state).toBe("human_agent");
      expect(computeMessagingWindow(ch, ago(HUMAN_AGENT_MS - 1), NOW).state).toBe("human_agent");
    });
    it("is closed at 7d and after", () => {
      expect(computeMessagingWindow(ch, ago(HUMAN_AGENT_MS), NOW).state).toBe("closed");
      expect(computeMessagingWindow(ch, ago(30 * 24 * H), NOW).state).toBe("closed");
    });
  });

  it("other channels have no window", () => {
    expect(computeMessagingWindow("telegram", null, NOW)).toEqual({ state: "open", expiresAt: null, humanAgentUntil: null });
    expect(computeMessagingWindow("webchat", ago(40 * 24 * H), NOW).state).toBe("open");
  });

  it("treats an invalid date as no inbound", () => {
    expect(computeMessagingWindow("instagram", "not-a-date", NOW).state).toBe("closed");
  });
});

describe("lastInboundOf", () => {
  it("takes the newest customer message only (echoes/our messages never count)", () => {
    const msgs = [
      { from: "them", createdAt: ago(5 * H) },
      { from: "human", createdAt: ago(1 * H) },
      { from: "them", createdAt: ago(3 * H) },
      { from: "ai", createdAt: ago(2 * H) },
    ];
    expect(lastInboundOf(msgs)).toEqual(ago(3 * H));
    expect(lastInboundOf([{ from: "human", createdAt: NOW }])).toBeNull();
  });
});

describe("decideSendPolicy", () => {
  const open = computeMessagingWindow("instagram", ago(H), NOW);
  const human = computeMessagingWindow("instagram", ago(2 * 24 * H), NOW);
  const closed = computeMessagingWindow("instagram", ago(8 * 24 * H), NOW);

  it("RESPONSE inside 24h for staff and automations", () => {
    expect(decideSendPolicy(open)).toEqual({ ok: true, policy: { messagingType: "RESPONSE", tag: null } });
    expect(decideSendPolicy(open, { automated: true })).toEqual({ ok: true, policy: { messagingType: "RESPONSE", tag: null } });
  });
  it("HUMAN_AGENT for staff in 24h-7d, refused for automations", () => {
    expect(decideSendPolicy(human)).toEqual({ ok: true, policy: { messagingType: "MESSAGE_TAG", tag: "HUMAN_AGENT" } });
    expect(decideSendPolicy(human, { automated: true })).toEqual({ ok: false, reason: "automation_outside_window" });
  });
  it("refuses everything after 7d", () => {
    expect(decideSendPolicy(closed)).toEqual({ ok: false, reason: "window_closed" });
    expect(decideSendPolicy(closed, { automated: true })).toEqual({ ok: false, reason: "window_closed" });
  });
  it("maps to Graph fields", () => {
    expect(policyFields({ messagingType: "RESPONSE", tag: null })).toEqual({ messaging_type: "RESPONSE" });
    expect(policyFields({ messagingType: "MESSAGE_TAG", tag: "HUMAN_AGENT" })).toEqual({ messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" });
  });
  it("refusals are 409 with a code and the window", () => {
    const e = windowRefusal("window_closed", closed);
    expect(e.getStatus()).toBe(409);
    expect(e.getResponse()).toMatchObject({ code: "messaging.window_closed", window: { state: "closed" } });
    expect(windowRefusal("automation_outside_window", human).getResponse()).toMatchObject({ code: "messaging.window_automation" });
  });
});
