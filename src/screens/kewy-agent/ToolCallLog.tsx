import { useState } from "react";
import type { Tx } from "@/lib/tx";
import { useFetch } from "@/api/useFetch";
import { Modal } from "@/components/Modal";
import { Badge } from "@/components/Badge";
import { ErrorRow } from "@/screens/settings/form";
import { callBadge, type ToolCall } from "./toolCalls";

const preStyle = {
  margin: 0,
  padding: 10,
  borderRadius: 6,
  background: "var(--bg-2)",
  fontFamily: "var(--font-mono)",
  fontSize: 12,
  whiteSpace: "pre-wrap" as const,
  wordBreak: "break-word" as const,
  maxHeight: 220,
  overflow: "auto",
};

/**
 * The recent calls the agent made to one HTTP tool or MCP server.
 * `path` is the CRM endpoint that returns them (newest first, last 30 days).
 */
export function ToolCallLog({
  tx,
  title,
  path,
  showToolName,
  onClose,
}: {
  tx: Tx;
  title: string;
  path: string;
  /** For an MCP server, which of its tools each call used. */
  showToolName?: boolean;
  onClose: () => void;
}) {
  const callsQ = useFetch<ToolCall[]>(path);
  const [open, setOpen] = useState<string | null>(null);
  const calls = callsQ.data ?? [];

  return (
    <Modal onClose={onClose} label={title} width={640}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <div style={{ fontWeight: 600, flex: 1 }}>{title}</div>
          <button type="button" className="btn ghost sm" onClick={() => callsQ.refetch()}>
            {tx("Refresh", "تحديث")}
          </button>
        </div>
        <div className="muted" style={{ fontSize: 12 }}>
          {tx(
            "Calls your agent made in the last 30 days, newest first. Header values are hidden.",
            "الطلبات اللي عملها وكيلك آخر 30 يوم، الأحدث أولاً. قيم الترويسات مخفية.",
          )}
        </div>
        <ErrorRow message={callsQ.error} />
        {callsQ.loading && !callsQ.data && <div className="muted">{tx("Loading…", "جارِ التحميل…")}</div>}
        {!callsQ.loading && calls.length === 0 && !callsQ.error && (
          <div className="muted" style={{ textAlign: "center", padding: 24 }}>
            {tx("No calls yet.", "ما في طلبات بعد.")}
          </div>
        )}
        <div style={{ maxHeight: "60vh", overflow: "auto" }}>
          {calls.map((call) => {
            const badge = callBadge(call);
            const expanded = open === call.id;
            return (
              <div key={call.id} style={{ borderBottom: "1px solid var(--line-soft)" }}>
                <button
                  type="button"
                  onClick={() => setOpen(expanded ? null : call.id)}
                  aria-expanded={expanded}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    width: "100%",
                    padding: "10px 4px",
                    background: "none",
                    border: 0,
                    cursor: "pointer",
                    textAlign: "start",
                    color: "inherit",
                  }}
                >
                  <Badge kind={badge.kind} dot>
                    {badge.text === "OK" ? tx("OK", "تمام") : badge.text === "Failed" ? tx("Failed", "فشل") : badge.text}
                  </Badge>
                  {showToolName && (
                    <span className="mono" style={{ fontSize: 12 }}>
                      {call.tool_name}
                    </span>
                  )}
                  {call.test_run && <Badge kind="info">{tx("Test", "تجربة")}</Badge>}
                  <span style={{ flex: 1 }} />
                  <span className="muted" style={{ fontSize: 12 }}>
                    {call.duration_ms} ms
                  </span>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {new Date(call.created_at).toLocaleString()}
                  </span>
                </button>
                {expanded && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "0 4px 12px" }}>
                    <div style={{ fontSize: 12, fontWeight: 500 }}>{tx("Sent", "المُرسَل")}</div>
                    <pre style={preStyle}>{JSON.stringify(call.arguments, null, 2)}</pre>
                    {call.error && (
                      <>
                        <div style={{ fontSize: 12, fontWeight: 500 }}>{tx("Error", "الخطأ")}</div>
                        <pre style={{ ...preStyle, color: "var(--bad)" }}>{call.error}</pre>
                      </>
                    )}
                    {call.result && (
                      <>
                        <div style={{ fontSize: 12, fontWeight: 500 }}>{tx("Response", "الرد")}</div>
                        <pre style={preStyle}>{call.result}</pre>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
