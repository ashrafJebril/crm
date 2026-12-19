import { useState } from "react";
import { api, ApiError } from "@/api/client";
import { usePermissions } from "@/auth/usePermissions";
import { makeTx } from "@/lib/tx";
import { useTweaks } from "@/tweaks/context";
import { isAiHandling } from "./AssignMenu.model";
import type { ConversationState } from "./CloseConversationDialog";

export interface TakeoverBannerProps {
  conversation: { id: string; aiEnabled?: boolean | null; aiPausedAt?: string | null; assigneeId?: string | null };
  /** The AI agent's display name (default "AI agent"). */
  aiName?: string;
  /** After takeover / handback (the response's state fields). */
  onChange?: (state: ConversationState | null) => void;
}

/**
 * respond.io parity: "<AI> is handling this conversation" above the composer,
 * with Take over (assign to me + pause the AI). While a person has taken a
 * thread the AI had, it offers "Hand back to <AI>". Renders nothing otherwise.
 */
export function TakeoverBanner({ conversation, aiName, onChange }: TakeoverBannerProps) {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const { can } = usePermissions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handling = isAiHandling(conversation);
  const paused = !!conversation.aiEnabled && !!conversation.aiPausedAt;
  if (!handling && !paused) return null;
  const name = aiName || tx("AI agent", "الوكيل الذكي");
  const canAct = can("conversations.update");

  const act = async (path: "takeover" | "handback") => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ conversation: ConversationState | null }>(`/conversations/${conversation.id}/${path}`);
      onChange?.(res?.conversation ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : tx("Request failed", "فشل الطلب"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="status"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "8px 12px",
        borderRadius: 10,
        border: "1px solid var(--line-soft)",
        background: "var(--bg-2)",
        fontSize: 13,
      }}
    >
      <span aria-hidden>✨</span>
      <span dir="auto" style={{ flex: 1 }}>
        {handling
          ? tx(`${name} is handling this conversation`, `${name} يتولّى هذه المحادثة`)
          : tx(`A teammate took over from ${name}`, `تولّى أحد أعضاء الفريق المحادثة بدلًا من ${name}`)}
      </span>
      {error && (
        <span role="alert" dir="auto" style={{ fontSize: 11.5, color: "var(--bad)" }}>
          {error}
        </span>
      )}
      {canAct && handling && (
        <button type="button" className="btn sm primary" disabled={busy} onClick={() => void act("takeover")}>
          {tx("Take over", "تولَّ المحادثة")}
        </button>
      )}
      {canAct && paused && (
        <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void act("handback")}>
          {tx(`Hand back to ${name}`, `أعِدها إلى ${name}`)}
        </button>
      )}
    </div>
  );
}
