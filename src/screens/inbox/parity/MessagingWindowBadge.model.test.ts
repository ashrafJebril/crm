import { describe, expect, it } from "vitest";
import { formatRemaining, refreshEvery, windowBadge } from "./MessagingWindowBadge.model";

const en = (e: string) => e;
const ar = (_e: string, a: string) => a;
const NOW = new Date("2026-12-19T12:00:00.000Z");
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
const H = 3_600_000;

describe("formatRemaining", () => {
  it("English and natural Arabic", () => {
    expect(formatRemaining(5 * H + 12 * 60_000, en)).toBe("5h 12m");
    expect(formatRemaining(3 * 24 * H + 4 * H, en)).toBe("3d 4h");
    expect(formatRemaining(8 * 60_000, en)).toBe("8m");
    expect(formatRemaining(3 * 24 * H + 4 * H, ar)).toBe("3 أيام و4 ساعات");
    expect(formatRemaining(2 * H, ar)).toBe("ساعتان");
    expect(formatRemaining(24 * H, ar)).toBe("يوم");
    expect(formatRemaining(-5, ar)).toBe("أقل من دقيقة");
  });
});

describe("windowBadge", () => {
  it("open: countdown, no hint; warns under 2h", () => {
    const v = windowBadge({ state: "open", expiresAt: at(5 * H), humanAgentUntil: at(6 * 24 * H) }, "instagram", en, NOW)!;
    expect(v).toMatchObject({ tone: "ok", label: "Window open · 5h left", hint: null, blocksFreeText: false });
    expect(windowBadge({ state: "open", expiresAt: at(H), humanAgentUntil: null }, "whatsapp", en, NOW)!.tone).toBe("warn");
    expect(windowBadge({ state: "open", expiresAt: at(5 * H), humanAgentUntil: null }, "whatsapp", ar, NOW)!.label).toBe("النافذة مفتوحة · باقي 5 ساعات");
  });
  it("human_agent: HUMAN_AGENT hint with the deadline", () => {
    const v = windowBadge({ state: "human_agent", expiresAt: at(-2 * H), humanAgentUntil: at(3 * 24 * H) }, "facebook", en, NOW)!;
    expect(v.label).toBe("HUMAN_AGENT · 3d left");
    expect(v.hint).toMatch(/^24h window closed — HUMAN_AGENT until /);
    expect(v.blocksFreeText).toBe(false);
    expect(windowBadge({ state: "human_agent", expiresAt: null, humanAgentUntil: at(H) }, "instagram", ar, NOW)!.hint).toMatch(/انتهت نافذة الـ24 ساعة/);
  });
  it("template_only and closed block free text", () => {
    expect(windowBadge({ state: "template_only", expiresAt: at(-H), humanAgentUntil: null }, "whatsapp", en, NOW)).toMatchObject({
      hint: "Only templates can be sent — the customer's 24-hour window is closed.",
      blocksFreeText: true,
    });
    const closed = windowBadge({ state: "closed", expiresAt: null, humanAgentUntil: null }, "instagram", en, NOW)!;
    expect(closed.tone).toBe("bad");
    expect(closed.hint).toMatch(/^Closed: the customer must message first/);
    expect(windowBadge({ state: "closed", expiresAt: null, humanAgentUntil: null }, "instagram", ar, NOW)!.hint).toMatch(/يجب أن يراسلك العميل أولًا/);
  });
  it("no window, or a channel without one → nothing", () => {
    expect(windowBadge(null, "whatsapp", en, NOW)).toBeNull();
    expect(windowBadge({ state: "open", expiresAt: null, humanAgentUntil: null }, "telegram", en, NOW)).toBeNull();
  });
  it("refresh cadence", () => {
    expect(refreshEvery({ state: "open", expiresAt: at(H), humanAgentUntil: null }, NOW)).toBe(60_000);
    expect(refreshEvery({ state: "human_agent", expiresAt: null, humanAgentUntil: at(3 * 24 * H) }, NOW)).toBe(600_000);
    expect(refreshEvery({ state: "closed", expiresAt: null, humanAgentUntil: null }, NOW)).toBeNull();
  });
});
