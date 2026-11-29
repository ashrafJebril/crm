import { describe, expect, it } from "vitest";
import type { Flag } from "./trainingApi";
import { flagStatusLabel, sortFlags } from "./trainingView";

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

describe("flagStatusLabel", () => {
  it("is bilingual for every status", () => {
    for (const s of ["open", "trained", "dismissed", "promoted"] as const) {
      const [en, ar] = flagStatusLabel(s, tx).split("|");
      expect(en).toBeTruthy();
      expect(ar).toMatch(/[؀-ۿ]/);
    }
  });
});
