import { describe, expect, it } from "vitest";
import { lifecycleLabel, lifecycleOptions, normalizeLifecycle } from "./lifecycle";

const en = (a: string) => a;
describe("lifecycle", () => {
  it("normalises legacy casing", () => {
    expect(normalizeLifecycle("Lead")).toBe("lead");
    expect(normalizeLifecycle("VIP")).toBe("VIP");
  });
  it("labels case-insensitively", () => {
    expect(lifecycleLabel(en, "Customer")).toBe("Customer");
    expect(lifecycleLabel((_a, b) => b, "churned")).toBe("متوقف");
    expect(lifecycleLabel((_a, b) => b, "Lead")).toBe("عميل محتمل");
    expect(lifecycleLabel(en, "BLOCKED")).toBe("Blocked");
    expect(lifecycleLabel((_a, b) => b, "blocked")).toBe("محظور");
  });
  it("does not duplicate a legacy value as a custom option", () => {
    expect(lifecycleOptions("Lead")).toEqual(["lead", "customer", "churned", "patient", "blocked"]);
    expect(lifecycleOptions("prospect")[0]).toBe("prospect");
  });
});

import {
  canonicalStageKey,
  defaultStageKey,
  findStage,
  groupStages,
  lifecycleActorLabel,
  moveKey,
  stageLabel,
  stageName,
  stageOptions,
  type LifecycleStage,
} from "./lifecycle";

const st = (o: Partial<LifecycleStage>): LifecycleStage => ({
  id: o.key ?? "x", key: "x", name: "X", emoji: null, description: null, position: 0,
  kind: "active", isDefault: false, isWon: false, archived: false, ...o,
});
const STAGES = [
  st({ key: "churned", name: "Churned", emoji: "🥶", kind: "lost", position: 3 }),
  st({ key: "lead", name: "New Lead", emoji: "🆕", isDefault: true, position: 0 }),
  st({ key: "payment", name: "دفع", emoji: "💳", position: 1 }),
  st({ key: "old", name: "Old", position: 2, archived: true }),
];
const ar = (_a: string, b: string) => b;

describe("workspace lifecycle stages", () => {
  it("groups live stages active-first by position", () => {
    const g = groupStages(STAGES);
    expect(g.active.map((s) => s.key)).toEqual(["lead", "payment"]);
    expect(g.lost.map((s) => s.key)).toEqual(["churned"]);
  });
  it("translates untouched seeded names, keeps custom names", () => {
    expect(stageName(ar, STAGES[1])).toBe("عميل جديد");
    expect(stageName(ar, st({ key: "lead", name: "Prospect" }))).toBe("Prospect");
    expect(stageName(en, STAGES[1])).toBe("New Lead");
  });
  it("labels with emoji, falls back to the static label, empty for none", () => {
    expect(stageLabel(en, STAGES, "payment")).toBe("💳 دفع");
    expect(stageLabel(en, STAGES, "Lead", { emoji: false })).toBe("New Lead");
    expect(stageLabel(en, null, "customer")).toBe("Customer");
    expect(stageLabel(en, STAGES, "vip")).toBe("vip");
    expect(stageLabel(en, STAGES, "")).toBe("");
  });
  it("options: stages (active then lost), current kept when unknown, static fallback", () => {
    expect(stageOptions(STAGES, "lead")).toEqual(["lead", "payment", "churned"]);
    expect(stageOptions(STAGES, "old")).toEqual(["old", "lead", "payment", "churned"]);
    expect(stageOptions(null, "Lead")).toEqual(["lead", "customer", "churned", "patient", "blocked"]);
  });
  it("finds keys case-insensitively and picks the default", () => {
    expect(findStage(STAGES, "LEAD")?.key).toBe("lead");
    expect(canonicalStageKey(STAGES, "Lead")).toBe("lead");
    expect(defaultStageKey(STAGES)).toBe("lead");
    expect(defaultStageKey(null)).toBe("lead");
    expect(defaultStageKey([st({ key: "a" })])).toBe("a");
  });
  it("moves keys within bounds", () => {
    expect(moveKey(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveKey(["a", "b", "c"], "c", 1)).toEqual(["a", "b", "c"]);
    expect(moveKey(["a"], "z", 1)).toEqual(["a"]);
  });
  it("describes the actor of a change", () => {
    expect(lifecycleActorLabel(en, { type: "user", id: "u1", name: "Noor" })).toBe("by Noor");
    expect(lifecycleActorLabel(ar, { type: "ai", id: null, name: null })).toBe("بواسطة الوكيل الذكي");
    expect(lifecycleActorLabel(en, { type: "import", id: null, name: null })).toBe("by an import");
    expect(lifecycleActorLabel(en, { type: "system", id: null, name: null })).toBe("by the system");
  });
});
