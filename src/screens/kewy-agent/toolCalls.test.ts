import { describe, expect, it } from "vitest";
import { callBadge, type ToolCall } from "./toolCalls";

const base: ToolCall = {
  id: "c1", tool_name: "weather", arguments: {}, ok: true, status_code: null,
  duration_ms: 5, result: "", error: null, test_run: false, created_at: "2026-11-29T10:00:00Z",
};

describe("callBadge", () => {
  it("shows the HTTP status when there is one", () => {
    expect(callBadge({ ...base, status_code: 200 })).toEqual({ kind: "ok", text: "200" });
    expect(callBadge({ ...base, ok: false, status_code: 404 })).toEqual({ kind: "bad", text: "404" });
  });

  it("says OK or Failed without a status", () => {
    expect(callBadge(base)).toEqual({ kind: "ok", text: "OK" });
    expect(callBadge({ ...base, ok: false, error: "x" })).toEqual({ kind: "bad", text: "Failed" });
  });
});
