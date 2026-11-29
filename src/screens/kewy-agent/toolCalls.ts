import type { BadgeKind } from "@/components/Badge";

/** One call the agent made to a tool, as l logged it (kept 30 days). */
export interface ToolCall {
  id: string;
  tool_name: string;
  arguments: Record<string, unknown>;
  ok: boolean;
  status_code: number | null;
  duration_ms: number;
  result: string;
  error: string | null;
  test_run: boolean;
  created_at: string;
}

/** The status badge for a call: the HTTP code when there is one, else OK / Failed. */
export function callBadge(call: ToolCall): { kind: BadgeKind; text: string } {
  const kind: BadgeKind = call.ok ? "ok" : "bad";
  if (call.status_code !== null) return { kind, text: String(call.status_code) };
  return { kind, text: call.ok ? "OK" : "Failed" };
}
