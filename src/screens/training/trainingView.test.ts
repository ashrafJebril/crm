import { describe, expect, it } from "vitest";
import type { Flag } from "./trainingApi";
import { flagStatusLabel, keepAfterUpdate, sortFlags } from "./trainingView";

const f = (id: string, status: Flag["status"], created_at: string): Flag => ({
  id, agent_id: "a", message_id: null, trace_id: null, customer_message: "q", ai_reply: "r", reason: null,
  flagged_by_id: "u", flagged_by_name: "U", status, created_at, correction: null,
});
const tx = (en: string, ar: string) => `${en}|${ar}`;

describe("sortFlags", () => {
  it("puts open first, then newest first within each group", () => {
    const out = sortFlags([
      f("t-new", "trained", "2026-03-03T00:00:00Z"),
      f("o-old", "open", "2026-01-01T00:00:00Z"),
      f("t-old", "trained", "2026-02-01T00:00:00Z"),
      f("o-new", "open", "2026-01-05T00:00:00Z"),
      f("d", "dismissed", "2026-04-01T00:00:00Z"),
    ]);
    expect(out.map((x) => x.id)).toEqual(["o-new", "o-old", "d", "t-new", "t-old"]);
  });
  it("does not mutate its input", () => {
    const input = [f("a", "trained", "2026-01-01T00:00:00Z"), f("b", "open", "2026-01-01T00:00:00Z")];
    sortFlags(input);
    expect(input.map((x) => x.id)).toEqual(["a", "b"]);
  });
});

describe("keepAfterUpdate", () => {
  it("keeps a card whose new status matches the filter, or any card under all", () => {
    expect(keepAfterUpdate(f("a", "trained", "2026-01-01T00:00:00Z"), "trained")).toBe(true);
    expect(keepAfterUpdate(f("a", "trained", "2026-01-01T00:00:00Z"), "all")).toBe(true);
    expect(keepAfterUpdate(f("a", "dismissed", "2026-01-01T00:00:00Z"), "all")).toBe(true);
  });
  it("drops a card that no longer matches the filter", () => {
    expect(keepAfterUpdate(f("a", "trained", "2026-01-01T00:00:00Z"), "open")).toBe(false);
    expect(keepAfterUpdate(f("a", "dismissed", "2026-01-01T00:00:00Z"), "trained")).toBe(false);
  });
});

describe("flagStatusLabel", () => {
  it("is bilingual for every status", () => {
    for (const s of ["open", "trained", "dismissed", "promoted"] as const) {
      const [en, ar] = flagStatusLabel(s, tx).split("|");
      expect(en).toBeTruthy();
      expect(ar).toMatch(/[؀-ۿ]/);
    }
  });
});
