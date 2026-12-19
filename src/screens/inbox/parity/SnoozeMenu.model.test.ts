import { describe, expect, it } from "vitest";
import { SNOOZE_MAX_MS, customSnoozeError, isSnoozed, snoozeUntil, toLocalInput } from "./SnoozeMenu.model";

// Wednesday 2026-12-16 14:30 local time.
const NOW = new Date(2026, 11, 16, 14, 30, 0, 0);

describe("snoozeUntil", () => {
  it("adds hours for the short presets", () => {
    expect(snoozeUntil("1h", NOW).getTime() - NOW.getTime()).toBe(3600_000);
    expect(snoozeUntil("3h", NOW).getTime() - NOW.getTime()).toBe(3 * 3600_000);
  });
  it("tomorrow is 09:00 the next day", () => {
    const d = snoozeUntil("tomorrow", NOW);
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 11, 17, 9, 0]);
  });
  it("next week is the next Monday at 09:00, a full week on a Monday", () => {
    const d = snoozeUntil("next_week", NOW);
    expect(d.getDay()).toBe(1);
    expect(d.getDate()).toBe(21);
    expect(d.getHours()).toBe(9);
    const monday = new Date(2026, 11, 21, 8, 0);
    expect(snoozeUntil("next_week", monday).getDate()).toBe(28);
    const sunday = new Date(2026, 11, 20, 23, 0);
    expect(snoozeUntil("next_week", sunday).getDate()).toBe(21);
  });
  it("tomorrow crosses month and year ends", () => {
    const d = snoozeUntil("tomorrow", new Date(2026, 11, 31, 22, 0));
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2027, 0, 1]);
  });
});

describe("customSnoozeError", () => {
  it("rejects empty, unparsable, past and over-a-year values", () => {
    expect(customSnoozeError("", NOW)).toBe("invalid");
    expect(customSnoozeError("nope", NOW)).toBe("invalid");
    expect(customSnoozeError(toLocalInput(new Date(NOW.getTime() - 60_000)), NOW)).toBe("past");
    expect(customSnoozeError(toLocalInput(new Date(NOW.getTime() + SNOOZE_MAX_MS + 3600_000)), NOW)).toBe("too_far");
    expect(customSnoozeError(toLocalInput(new Date(NOW.getTime() + 2 * 3600_000)), NOW)).toBeNull();
  });
});

describe("toLocalInput / isSnoozed", () => {
  it("formats local time for datetime-local", () => {
    expect(toLocalInput(new Date(2026, 0, 5, 7, 3))).toBe("2026-01-05T07:03");
  });
  it("is snoozed only for a future time", () => {
    expect(isSnoozed(null, NOW)).toBe(false);
    expect(isSnoozed("garbage", NOW)).toBe(false);
    expect(isSnoozed(new Date(NOW.getTime() + 1000), NOW)).toBe(true);
    expect(isSnoozed(new Date(NOW.getTime() - 1000).toISOString(), NOW)).toBe(false);
  });
});
