import { useMemo, useState, type CSSProperties } from "react";
import { api, ApiError } from "@/api/client";
import { useFetch } from "@/api/useFetch";
import { useAuth } from "@/auth/context";
import { usePermissions } from "@/auth/usePermissions";
import { makeTx } from "@/lib/tx";
import { useTweaks } from "@/tweaks/context";
import { Popover } from "../Popover";
import {
  assigneeLabel,
  filterAssignOptions,
  isAiHandling,
  sortByPresence,
  type AssignableMember,
  type AssignableTeam,
  type AssignTarget,
} from "./AssignMenu.model";
import type { ConversationState } from "./CloseConversationDialog";
import { PresenceDot } from "./PresenceDot";
import { usePresence } from "./usePresence";

export const TEAMS_PATH = "/teams";

export interface AssignMenuProps {
  conversation: {
    id: string;
    assigneeId: string | null;
    teamId?: string | null;
    aiEnabled?: boolean | null;
    aiPausedAt?: string | null;
  };
  /** After the server applied the assignment (`assigned: false` = nobody in the team qualified). */
  onAssigned?: (res: { assigned: boolean; userId: string | null; teamId: string | null; conversation: ConversationState | null }) => void;
  /** The AI agent's display name (default "AI agent"). */
  aiName?: string;
  disabled?: boolean;
}

const ITEM: CSSProperties = { display: "flex", alignItems: "center", gap: 8, width: "100%", justifyContent: "flex-start", textAlign: "start" };
const HEAD: CSSProperties = { fontSize: 10.5, color: "var(--ink-3)", textTransform: "uppercase", padding: "6px 6px 2px" };

/**
 * respond.io parity: assign a conversation — search, the AI agent, "Assign to
 * me", "Unassign", members (with presence dots, online first) and teams
 * (the team's own distribution rule picks the member). Calls
 * POST /conversations/:id/assign.
 */
export function AssignMenu({ conversation, onAssigned, aiName, disabled }: AssignMenuProps) {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const { user } = useAuth();
  const meId = user?.id ?? null;
  const { can } = usePermissions();
  const team = useFetch<AssignableMember[]>("/team", { staleMs: 60_000 });
  const teams = useFetch<AssignableTeam[]>(TEAMS_PATH, { staleMs: 60_000 });
  const { statusOf } = usePresence();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const members = team.data ?? [];
  const filtered = useMemo(() => filterAssignOptions(members, teams.data ?? [], query), [members, teams.data, query]);
  const sorted = sortByPresence(filtered.members, statusOf, meId);
  const aiOn = isAiHandling(conversation);
  const canAssign = can("conversations.update") && !disabled;
  const aiLabel = aiName || tx("AI agent", "الوكيل الذكي");

  const assign = async (target: AssignTarget, close: () => void) => {
    close();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.post<{ assigned: boolean; userId: string | null; teamId: string | null; conversation: ConversationState | null }>(
        `/conversations/${conversation.id}/assign`,
        { target },
      );
      if (target.type === "team" && !res.userId) {
        setNotice(
          res.assigned
            ? tx("Moved to the team queue", "نُقلت إلى قائمة الفريق")
            : tx("No team member is available — it waits in the team queue", "لا يوجد عضو متاح في الفريق — تنتظر في قائمة الفريق"),
        );
      }
      onAssigned?.(res);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : tx("Could not assign", "تعذّر الإسناد"));
    } finally {
      setBusy(false);
    }
  };

  const teamName = conversation.teamId ? (teams.data ?? []).find((x) => x.id === conversation.teamId)?.name : null;
  const label = assigneeLabel(conversation, members, tx, aiLabel);

  return (
    <div style={{ display: "inline-flex", flexDirection: "column", gap: 2 }}>
      <Popover
        role="menu"
        ariaLabel={tx("Assign conversation", "إسناد المحادثة")}
        disabled={!canAssign || busy}
        triggerClassName="btn sm"
        panelStyle={{ minWidth: 260 }}
        trigger={
          <span dir="auto" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            {conversation.assigneeId && <PresenceDot status={statusOf(conversation.assigneeId)} />}
            {!conversation.assigneeId && aiOn && <span aria-hidden>✨</span>}
            {label}
            {teamName && <span className="muted" style={{ fontSize: 11 }}>· {teamName}</span>}
            <span aria-hidden style={{ fontSize: 9, opacity: 0.7 }}>▾</span>
          </span>
        }
      >
        {(close) => (
          <div role="none" style={{ display: "grid", gap: 2 }}>
            <input
              type="search"
              dir="auto"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tx("Search people or teams", "ابحث عن شخص أو فريق")}
              aria-label={tx("Search people or teams", "ابحث عن شخص أو فريق")}
              style={{ height: 30, marginBottom: 4 }}
            />
            <div style={{ display: "grid", gap: 2, maxHeight: 340, overflowY: "auto" }}>
              {!query && (
                <>
                  <button type="button" role="menuitemradio" aria-checked={aiOn && !conversation.assigneeId} className="btn sm ghost" style={ITEM} onClick={() => void assign({ type: "ai" }, close)}>
                    <span aria-hidden>✨</span>
                    <span style={{ flex: 1 }}>{aiLabel}</span>
                  </button>
                  {meId && conversation.assigneeId !== meId && (
                    <button type="button" role="menuitem" className="btn sm ghost" style={ITEM} onClick={() => void assign({ type: "user", userId: meId }, close)}>
                      <span aria-hidden>🙋</span>
                      <span style={{ flex: 1 }}>{tx("Assign to me", "إسناد إليّ")}</span>
                    </button>
                  )}
                  {(conversation.assigneeId || aiOn) && (
                    <button type="button" role="menuitem" className="btn sm ghost" style={ITEM} onClick={() => void assign({ type: "unassign" }, close)}>
                      <span aria-hidden>⊘</span>
                      <span style={{ flex: 1 }}>{tx("Unassign", "إلغاء الإسناد")}</span>
                    </button>
                  )}
                </>
              )}
              {sorted.length > 0 && <div style={HEAD}>{tx("People", "الأشخاص")}</div>}
              {sorted.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={conversation.assigneeId === m.id}
                  className={`btn sm ${conversation.assigneeId === m.id ? "primary" : "ghost"}`}
                  style={ITEM}
                  onClick={() => void assign({ type: "user", userId: m.id }, close)}
                >
                  <PresenceDot status={statusOf(m.id)} />
                  <span dir="auto" style={{ flex: 1 }}>
                    {m.name}
                    {m.id === meId ? ` (${tx("me", "أنا")})` : ""}
                  </span>
                </button>
              ))}
              {filtered.teams.length > 0 && <div style={HEAD}>{tx("Teams", "الفرق")}</div>}
              {filtered.teams.map((tm) => (
                <button
                  key={tm.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={conversation.teamId === tm.id && !conversation.assigneeId}
                  className="btn sm ghost"
                  style={ITEM}
                  onClick={() => void assign({ type: "team", teamId: tm.id }, close)}
                >
                  <span aria-hidden>👥</span>
                  <span dir="auto" style={{ flex: 1 }}>{tm.name}</span>
                  <span className="muted" style={{ fontSize: 10.5 }}>{tm.memberIds?.length ?? 0}</span>
                </button>
              ))}
              {query && sorted.length === 0 && filtered.teams.length === 0 && (
                <div className="muted" style={{ fontSize: 12, padding: 6 }}>{tx("No matches", "لا توجد نتائج")}</div>
              )}
            </div>
          </div>
        )}
      </Popover>
      {notice && <span dir="auto" style={{ fontSize: 11, color: "var(--ink-3)" }}>{notice}</span>}
      {error && (
        <span role="alert" dir="auto" style={{ fontSize: 11, color: "var(--bad)" }}>
          {error}
        </span>
      )}
    </div>
  );
}
