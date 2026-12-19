import { useEffect, useState } from "react";
import type { Tx } from "@/lib/tx";
import { refreshEvery, windowBadge, type MessagingWindow } from "./MessagingWindowBadge.model";

/**
 * respond.io parity (parity:meta): the conversation's messaging window —
 * a badge with the countdown, plus the composer hint when free text is
 * limited ("24h window closed — HUMAN_AGENT until …", "Only templates can be
 * sent", "Closed: the customer must message first").
 *
 * `window` is the `window` field the API now returns on every conversation
 * (list and detail). Renders nothing for channels without a window.
 * `variant="badge"` shows only the badge (header / list); `"composer"` shows
 * the hint line above the composer (nothing while the window is open).
 */
export interface MessagingWindowBadgeProps {
  window: MessagingWindow | null | undefined;
  /** `conversation.channel`: "whatsapp" | "facebook" | "instagram" | … */
  channel: string;
  tx: Tx;
  variant?: "badge" | "composer";
}

export function MessagingWindowBadge({ window, channel, tx, variant = "badge" }: MessagingWindowBadgeProps) {
  const [now, setNow] = useState(() => new Date());
  const every = refreshEvery(window, now);
  useEffect(() => {
    if (!every) return;
    const id = setInterval(() => setNow(new Date()), every);
    return () => clearInterval(id);
  }, [every]);

  const view = windowBadge(window, channel, tx, now);
  if (!view) return null;

  if (variant === "composer") {
    if (!view.hint) return null;
    return (
      <div
        role="status"
        data-testid="window-hint"
        style={{
          fontSize: 12,
          padding: "6px 10px",
          borderRadius: 8,
          border: "1px solid var(--line-soft)",
          background: "var(--bg-2)",
          color: view.tone === "bad" ? "var(--bad)" : "var(--warn)",
          marginBottom: 6,
        }}
        dir="auto"
      >
        {view.hint}
      </div>
    );
  }

  return (
    <span className={`badge ${view.tone}`} title={view.hint ?? undefined} data-testid="window-badge">
      <span className="dot" />
      {view.label}
    </span>
  );
}

export default MessagingWindowBadge;
