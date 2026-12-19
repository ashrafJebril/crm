import { describe, expect, it } from "vitest";
import { autoCloseError, durationToMinutes, minutesToDuration, parseMaxOpen, sameMembers, toggleMember } from "./routingSettings.model";

describe("auto-close duration", () => {
  it("picks the largest whole unit", () => {
    expect(minutesToDuration(90)).toEqual({ value: 90, unit: "minutes" });
    expect(minutesToDuration(120)).toEqual({ value: 2, unit: "hours" });
    expect(minutesToDuration(2880)).toEqual({ value: 2, unit: "days" });
    expect(minutesToDuration(20160)).toEqual({ value: 14, unit: "days" });
  });
  it("round-trips to minutes", () => {
    expect(durationToMinutes(2, "hours")).toBe(120);
    expect(durationToMinutes(14, "days")).toBe(20160);
    expect(durationToMinutes(1.5, "hours")).toBe(90);
  });
  it("enforces 30 minutes .. 14 days", () => {
    expect(autoCloseError(29, "minutes")).toBe("too_short");
    expect(autoCloseError(30, "minutes")).toBeNull();
    expect(autoCloseError(14, "days")).toBeNull();
    expect(autoCloseError(15, "days")).toBe("too_long");
    expect(autoCloseError(0, "hours")).toBe("invalid");
    expect(autoCloseError(Number.NaN, "hours")).toBe("invalid");
  });
});

describe("team helpers", () => {
  it("parses max open", () => {
    expect(parseMaxOpen("")).toBeNull();
    expect(parseMaxOpen("  ")).toBeNull();
    expect(parseMaxOpen("5")).toBe(5);
    expect(parseMaxOpen("0")).toBe("invalid");
    expect(parseMaxOpen("10001")).toBe("invalid");
    expect(parseMaxOpen("2.5")).toBe("invalid");
    expect(parseMaxOpen("-1")).toBe("invalid");
  });
  it("toggles members and compares sets", () => {
    expect(toggleMember(["a", "b"], "c")).toEqual(["a", "b", "c"]);
    expect(toggleMember(["a", "b"], "a")).toEqual(["b"]);
    expect(sameMembers(["a", "b"], ["b", "a"])).toBe(true);
    expect(sameMembers(["a"], ["a", "b"])).toBe(false);
    expect(sameMembers(["a", "c"], ["a", "b"])).toBe(false);
  });
});
