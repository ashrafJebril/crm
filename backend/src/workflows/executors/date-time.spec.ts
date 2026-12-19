import { executeDateTime, isWithinSchedule, localClock } from "./date-time";

const amman = (hours: Record<string, Array<{ from: string; to: string }>>) => ({ timezone: "Asia/Amman", mode: "business_hours" as const, hours });

describe("date_time: business hours", () => {
  // Asia/Amman is UTC+3 all year (since 2022).
  const sunToThu = amman({ sun: [{ from: "09:00", to: "17:00" }], mon: [{ from: "09:00", to: "17:00" }], thu: [{ from: "09:00", to: "13:00" }] });

  it("reads the local weekday and time in the step's time zone", () => {
    expect(localClock(new Date("2026-12-20T06:30:00Z"), "Asia/Amman")).toEqual({ weekday: "sun", minutes: 9 * 60 + 30, stamp: "2026-12-20T09:30" });
    // Same instant, the previous calendar day in Los Angeles.
    expect(localClock(new Date("2026-12-20T06:30:00Z"), "America/Los_Angeles").weekday).toBe("sat");
  });

  it.each([
    ["Sunday 09:00 local (start is inclusive)", "2026-12-20T06:00:00Z", true],
    ["Sunday 08:59 local", "2026-12-20T05:59:00Z", false],
    ["Sunday 17:00 local (end is exclusive)", "2026-12-20T14:00:00Z", false],
    ["Thursday 12:59 local", "2026-12-24T09:59:00Z", true],
    ["Thursday 13:30 local", "2026-12-24T10:30:00Z", false],
    ["Friday (no hours)", "2026-12-25T08:00:00Z", false],
  ])("%s", (_n, iso, inside) => {
    expect(isWithinSchedule(sunToThu, new Date(iso))).toBe(inside);
  });

  it("handles ranges that span midnight (Friday 22:00 → 02:00 Saturday)", () => {
    const night = { timezone: "UTC", mode: "business_hours" as const, hours: { fri: [{ from: "22:00", to: "02:00" }] } };
    expect(isWithinSchedule(night, new Date("2026-12-25T23:00:00Z"))).toBe(true); // Fri 23:00
    expect(isWithinSchedule(night, new Date("2026-12-26T01:30:00Z"))).toBe(true); // Sat 01:30
    expect(isWithinSchedule(night, new Date("2026-12-26T02:00:00Z"))).toBe(false); // Sat 02:00
    expect(isWithinSchedule(night, new Date("2026-12-25T21:59:00Z"))).toBe(false);
    expect(isWithinSchedule(night, new Date("2026-12-27T01:00:00Z"))).toBe(false); // Sun 01:00
  });

  it("follows DST: 09:00 local is 09:00 on both sides of the switch (America/New_York)", () => {
    const ny = { timezone: "America/New_York", mode: "business_hours" as const, hours: { mon: [{ from: "09:00", to: "17:00" }] } };
    // Before the March 2026 switch (EST, UTC-5): Mon 2026-03-02 09:30 local = 14:30Z.
    expect(isWithinSchedule(ny, new Date("2026-03-02T14:30:00Z"))).toBe(true);
    expect(isWithinSchedule(ny, new Date("2026-03-02T13:30:00Z"))).toBe(false);
    // After (EDT, UTC-4): Mon 2026-03-09 09:30 local = 13:30Z.
    expect(isWithinSchedule(ny, new Date("2026-03-09T13:30:00Z"))).toBe(true);
    expect(isWithinSchedule(ny, new Date("2026-03-09T12:30:00Z"))).toBe(false);
  });

  it("follows DST in Europe/Berlin (the October fall-back day)", () => {
    const berlin = { timezone: "Europe/Berlin", mode: "business_hours" as const, hours: { sun: [{ from: "02:00", to: "03:00" }] } };
    // 2026-10-25: 03:00 CEST → 02:00 CET. 00:30Z = 02:30 CEST, 01:30Z = 02:30 CET — both inside.
    expect(isWithinSchedule(berlin, new Date("2026-10-25T00:30:00Z"))).toBe(true);
    expect(isWithinSchedule(berlin, new Date("2026-10-25T01:30:00Z"))).toBe(true);
    expect(isWithinSchedule(berlin, new Date("2026-10-25T02:30:00Z"))).toBe(false);
  });
});

describe("date_time: date range", () => {
  const range = { timezone: "Asia/Amman", mode: "date_range" as const, from: "2026-12-24T18:00", to: "2026-12-26T00:00" };
  it.each([
    ["before", "2026-12-24T14:59:00Z", false],
    ["at the start (local 18:00)", "2026-12-24T15:00:00Z", true],
    ["inside", "2026-12-25T12:00:00Z", true],
    ["at the end (exclusive)", "2026-12-25T21:00:00Z", false],
  ])("%s", (_n, iso, inside) => {
    expect(isWithinSchedule(range, new Date(iso))).toBe(inside);
  });

  it("executeDateTime reports the local time and takes the failure lane outside", () => {
    const out = executeDateTime(range, new Date("2026-12-24T14:00:00Z"));
    expect(out).toEqual({ output: { inside: false, localTime: "2026-12-24T17:00", weekday: "thu", timezone: "Asia/Amman" }, failed: true });
    expect(executeDateTime(range, new Date("2026-12-25T00:00:00Z")).failed).toBe(false);
  });
});
