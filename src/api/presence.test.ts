import { describe, expect, it, vi } from "vitest";

vi.mock("./realtime", () => ({ ensureSocket: () => ({ emit: vi.fn() }) }));

import { IDLE_MS, applyPresence, normalizeStatus, presenceColor, presenceLabel, shouldHeartbeat, toPresenceMap } from "./presence";

describe("presence model", () => {
  it("normalizes unknown statuses to offline", () => {
    expect(normalizeStatus("online")).toBe("online");
    expect(normalizeStatus("away")).toBe("away");
    expect(normalizeStatus("busy")).toBe("offline");
    expect(normalizeStatus(undefined)).toBe("offline");
  });

  it("builds a map from the list and skips rows without a userId", () => {
    const map = toPresenceMap([{ userId: "u1", status: "online", lastSeenAt: "t" }, { status: "online" }, { userId: "u2" }]);
    expect(map).toEqual({
      u1: { userId: "u1", status: "online", lastSeenAt: "t" },
      u2: { userId: "u2", status: "offline", lastSeenAt: null },
    });
    expect(toPresenceMap(null)).toEqual({});
  });

  it("applies updates immutably and returns the same map when nothing changed", () => {
    const m0 = toPresenceMap([{ userId: "u1", status: "online", lastSeenAt: "t" }]);
    expect(applyPresence(m0, { userId: "u1", status: "online", lastSeenAt: "t" })).toBe(m0);
    expect(applyPresence(m0, null)).toBe(m0);
    expect(applyPresence(m0, { status: "away" })).toBe(m0);
    const m1 = applyPresence(m0, { userId: "u1", status: "away", lastSeenAt: "t2" });
    expect(m1).not.toBe(m0);
    expect(m1.u1).toEqual({ userId: "u1", status: "away", lastSeenAt: "t2" });
    expect(m0.u1.status).toBe("online");
    expect(applyPresence(m1, { userId: "u9", status: "online" }).u9.status).toBe("online");
  });

  it("heartbeats only while visible and recently active", () => {
    const now = 1_000_000;
    expect(shouldHeartbeat(now - 1000, now, true)).toBe(true);
    expect(shouldHeartbeat(now - 1000, now, false)).toBe(false);
    expect(shouldHeartbeat(now - IDLE_MS, now, true)).toBe(false);
  });

  it("colours and labels each status bilingually", () => {
    const ar = (_e: string, a: string) => a;
    expect(presenceColor("online")).toBe("var(--ok)");
    expect(presenceColor("away")).toBe("var(--warn)");
    expect(presenceColor(undefined)).toContain("ink");
    expect(presenceLabel("online", ar)).toBe("متصل");
    expect(presenceLabel("away", ar)).toBe("بعيد");
    expect(presenceLabel("offline", ar)).toBe("غير متصل");
  });
});
