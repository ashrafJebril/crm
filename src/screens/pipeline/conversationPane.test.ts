import { describe, expect, it } from "vitest";
import { bubbleView, conversationPlacement, dayLabel, senderOf, startsDay, timeLabel } from "./conversationPane";

const tx = (en: string) => en;

describe("conversationPlacement", () => {
  const base = { conversationId: "cv1", canView: true, embedded: false, width: 1440 };

  it("is beside the ticket in the Pipeline drawer on a wide screen", () => {
    expect(conversationPlacement(base)).toBe("side");
    expect(conversationPlacement({ ...base, width: 1024 })).toBe("side");
  });

  it("is a tab where there is no room for a second pane", () => {
    expect(conversationPlacement({ ...base, width: 1023 })).toBe("tab");
    expect(conversationPlacement({ ...base, width: 390 })).toBe("tab");
    // The record sheet is one fixed column however wide the screen is.
    expect(conversationPlacement({ ...base, embedded: true })).toBe("tab");
  });

  it("is absent without a linked conversation or the right to read it", () => {
    expect(conversationPlacement({ ...base, conversationId: null })).toBe("none");
    expect(conversationPlacement({ ...base, conversationId: undefined })).toBe("none");
    expect(conversationPlacement({ ...base, canView: false })).toBe("none");
  });
});

describe("senderOf", () => {
  it("tells the customer, the AI and the team apart", () => {
    expect(senderOf({ from: "them" })).toBe("customer");
    expect(senderOf({ from: "ai", agent: "kewy-ai" })).toBe("ai");
    expect(senderOf({ from: "human" })).toBe("team");
  });

  it("marks an AI draft that was never delivered", () => {
    expect(senderOf({ from: "ai", agent: "kewy-ai (shadow)" })).toBe("aiDraft");
  });
});

describe("bubbleView", () => {
  it("shows an ordinary message's words", () => {
    expect(bubbleView({ body: "Two branches in Amman." }, tx)).toEqual({ text: "Two branches in Amman.", chip: null, note: null });
  });

  it("names media by a chip and drops the placeholder body", () => {
    expect(bubbleView({ body: "[image]", attach: "m1" }, tx)).toEqual({ text: "", chip: "Photo", note: null });
    expect(bubbleView({ body: "[audio]", attach: "m2" }, tx).chip).toBe("Voice message");
    expect(bubbleView({ body: "[document]", attach: "m3" }, tx).chip).toBe("File");
  });

  it("keeps a caption next to its attachment", () => {
    expect(bubbleView({ body: "This is our stamp card", attach: "m1" }, tx)).toEqual({ text: "This is our stamp card", chip: "Attachment", note: null });
  });

  it("says so when the media never saved, or the message could not be carried", () => {
    const lost = bubbleView({ body: "[video]" }, tx);
    expect(lost.text).toBe("");
    expect(lost.chip).toBeNull();
    expect(lost.note).toContain("Video couldn't be loaded");
    expect(bubbleView({ body: "•••••••" }, tx).note).toContain("Unsupported message");
  });
});

describe("days and times", () => {
  const now = new Date(2026, 10, 29, 12, 0);
  const at = (d: number, h = 10) => new Date(2026, 10, d, h, 0).toISOString();

  it("labels today, yesterday and older days", () => {
    expect(dayLabel(at(29), "en", tx, now)).toBe("Today");
    expect(dayLabel(at(28, 23), "en", tx, now)).toBe("Yesterday");
    expect(dayLabel(at(20), "en", tx, now)).not.toMatch(/Today|Yesterday/);
    expect(dayLabel(undefined, "en", tx, now)).toBe("");
    expect(dayLabel("not a date", "en", tx, now)).toBe("");
  });

  it("puts a separator above the first message of each day only", () => {
    const messages = [{ createdAt: at(28) }, { createdAt: at(28, 11) }, { createdAt: at(29) }, { createdAt: undefined }];
    const label = (iso: string | undefined) => dayLabel(iso, "en", tx, now);
    expect(messages.map((_, i) => startsDay(messages, i, label))).toEqual([true, false, true, false]);
  });

  it("falls back to the stored time only when there is no timestamp", () => {
    expect(timeLabel({ t: "09:15" })).toBe("09:15");
    expect(timeLabel({ t: "09:15", createdAt: "not a date" })).toBe("09:15");
    expect(timeLabel({ t: "09:15", createdAt: at(29, 14) })).not.toBe("09:15");
  });
});
