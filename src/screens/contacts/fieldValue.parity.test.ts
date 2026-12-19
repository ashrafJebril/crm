import { describe, expect, it } from "vitest";
import { parseFieldInput } from "./fieldValue";
import { decodeContactFilter, encodeContactFilter, EMPTY_CONTACT_FILTER, opsForType, toQuery, activeCount } from "./contactFilter";

describe("custom field parity types", () => {
  it("email / url / time", () => {
    expect(parseFieldInput("email", " A@B.io ")).toEqual({ ok: true, value: "a@b.io" });
    expect(parseFieldInput("email", "nope").ok).toBe(false);
    expect(parseFieldInput("url", "https://kewy.io")).toEqual({ ok: true, value: "https://kewy.io" });
    expect(parseFieldInput("url", "kewy.io").ok).toBe(false);
    expect(parseFieldInput("time", "9:05")).toEqual({ ok: true, value: "09:05" });
    expect(parseFieldInput("time", "٢٣:٤٥")).toEqual({ ok: true, value: "23:45" });
    expect(parseFieldInput("time", "25:00").ok).toBe(false);
    expect(parseFieldInput("time", "")).toEqual({ ok: true, value: null });
  });
  it("filter operators for the new types", () => {
    expect(opsForType("email")).toContain("contains");
    expect(opsForType("time")).toContain("gt");
  });
});

describe("blocked contacts filter", () => {
  it("rides on the query, counts as a facet and round-trips", () => {
    const f = { ...EMPTY_CONTACT_FILTER, blocked: "only" as const };
    expect(toQuery(f).get("blocked")).toBe("only");
    expect(toQuery(EMPTY_CONTACT_FILTER).has("blocked")).toBe(false);
    expect(activeCount(f)).toBe(1);
    expect(decodeContactFilter(encodeContactFilter(f)).blocked).toBe("only");
    expect(decodeContactFilter(encodeContactFilter(EMPTY_CONTACT_FILTER)).blocked).toBeUndefined();
  });
});
