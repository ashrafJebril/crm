import { describe, expect, it } from "vitest";
import type { PresenceStatus } from "@/api/presence";
import { assigneeLabel, filterAssignOptions, isAiHandling, sortByPresence } from "./AssignMenu.model";

const en = (e: string) => e;
const MEMBERS = [
  { id: "u1", name: "Sara", role: "Agent" },
  { id: "u2", name: "أحمد", role: "Manager" },
  { id: "u3", name: "Viewer Vic", role: "Viewer" },
  { id: "u4", name: "Omar", role: "Agent" },
];
const TEAMS = [
  { id: "t1", name: "Sales" },
  { id: "t2", name: "Support" },
];

describe("filterAssignOptions", () => {
  it("never offers viewers", () => {
    expect(filterAssignOptions(MEMBERS, TEAMS, "").members.map((m) => m.id)).toEqual(["u1", "u2", "u4"]);
  });
  it("matches case-insensitively and ignores Arabic diacritics", () => {
    expect(filterAssignOptions(MEMBERS, TEAMS, "sa").members.map((m) => m.id)).toEqual(["u1"]);
    expect(filterAssignOptions(MEMBERS, TEAMS, "sa").teams.map((t) => t.id)).toEqual(["t1"]);
    expect(filterAssignOptions(MEMBERS, TEAMS, "أَحْمَد").members.map((m) => m.id)).toEqual(["u2"]);
    expect(filterAssignOptions(MEMBERS, TEAMS, "vic").members).toEqual([]);
  });
});

describe("sortByPresence", () => {
  const status: Record<string, PresenceStatus> = { u1: "offline", u2: "away", u4: "online" };
  const of = (id: string) => status[id] ?? "offline";
  it("orders online, away, offline", () => {
    expect(sortByPresence(MEMBERS.slice(0, 2).concat(MEMBERS[3]), of).map((m) => m.id)).toEqual(["u4", "u2", "u1"]);
  });
  it("puts me first regardless of presence and does not mutate", () => {
    const list = [MEMBERS[0], MEMBERS[1], MEMBERS[3]];
    expect(sortByPresence(list, of, "u1").map((m) => m.id)).toEqual(["u1", "u4", "u2"]);
    expect(list.map((m) => m.id)).toEqual(["u1", "u2", "u4"]);
  });
  it("sorts by name within a status", () => {
    const all = [{ id: "a", name: "Zed" }, { id: "b", name: "Amy" }];
    expect(sortByPresence(all, () => "online").map((m) => m.id)).toEqual(["b", "a"]);
  });
});

describe("AI state and label", () => {
  it("isAiHandling: on and not paused", () => {
    expect(isAiHandling({ aiEnabled: true, aiPausedAt: null })).toBe(true);
    expect(isAiHandling({ aiEnabled: true, aiPausedAt: "2026-01-01" })).toBe(false);
    expect(isAiHandling({ aiEnabled: false })).toBe(false);
    expect(isAiHandling(null)).toBe(false);
  });
  it("labels the assignee, the AI or unassigned", () => {
    expect(assigneeLabel({ assigneeId: "u1" }, MEMBERS, en)).toBe("Sara");
    expect(assigneeLabel({ assigneeId: "gone" }, MEMBERS, en)).toBe("Assigned");
    expect(assigneeLabel({ assigneeId: null, aiEnabled: true }, MEMBERS, en, "Lina")).toBe("Lina");
    expect(assigneeLabel({ assigneeId: null, aiEnabled: true }, MEMBERS, en)).toBe("AI agent");
    expect(assigneeLabel({ assigneeId: null }, MEMBERS, en)).toBe("Unassigned");
  });
});
