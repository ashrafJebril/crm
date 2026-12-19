import { useMemo, useState } from "react";
import { api, ApiError } from "@/api/client";
import { useFetch } from "@/api/useFetch";
import { usePermissions } from "@/auth/usePermissions";
import { makeTx } from "@/lib/tx";
import { useTweaks } from "@/tweaks/context";
import { Popover } from "../Popover";
import { filterAssignOptions, type AssignableMember } from "./AssignMenu.model";
import { PresenceDot } from "./PresenceDot";
import { usePresence } from "./usePresence";

export interface Collaborator {
  userId: string;
  name: string;
  initials: string;
  color: string;
  status: string;
  addedById: string | null;
  createdAt: string;
}

export interface CollaboratorsPickerProps {
  conversationId: string;
  /** The assignee is never offered as a collaborator. */
  assigneeId?: string | null;
  /** After a change, with the new list. */
  onChange?: (list: Collaborator[]) => void;
  disabled?: boolean;
}

/**
 * respond.io parity: conversation collaborators — teammates who follow the
 * conversation and can see it even when they only see their assigned
 * conversations. Members @mentioned in a note are added automatically.
 */
export function CollaboratorsPicker({ conversationId, assigneeId, onChange, disabled }: CollaboratorsPickerProps) {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const { can } = usePermissions();
  const path = `/conversations/${conversationId}/collaborators`;
  const list = useFetch<Collaborator[]>(path);
  const team = useFetch<AssignableMember[]>("/team", { staleMs: 60_000 });
  const { statusOf } = usePresence();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useMemo(() => list.data ?? [], [list.data]);
  const canEdit = can("conversations.update") && !disabled;
  const candidates = useMemo(() => {
    const ids = new Set(current.map((c) => c.userId));
    return filterAssignOptions(team.data ?? [], [], query).members.filter((m) => !ids.has(m.id) && m.id !== assigneeId);
  }, [team.data, query, current, assigneeId]);

  const run = async (fn: () => Promise<Collaborator[]>) => {
    setBusy(true);
    setError(null);
    try {
      const next = await fn();
      list.setData(next);
      onChange?.(next);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : tx("Could not update collaborators", "تعذّر تحديث المتعاونين"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: "grid", gap: 6 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        {current.map((c) => (
          <span key={c.userId} className="badge" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <PresenceDot status={statusOf(c.userId)} size={7} />
            <span dir="auto">{c.name}</span>
            {canEdit && (
              <button
                type="button"
                className="btn ghost icon sm"
                aria-label={tx(`Remove ${c.name}`, `إزالة ${c.name}`)}
                disabled={busy}
                onClick={() => void run(() => api.delete<Collaborator[]>(`${path}/${c.userId}`))}
                style={{ height: 18, width: 18, minWidth: 18 }}
              >
                ×
              </button>
            )}
          </span>
        ))}
        {current.length === 0 && <span className="muted" style={{ fontSize: 12 }}>{tx("No collaborators", "لا يوجد متعاونون")}</span>}
        {canEdit && (
          <Popover
            role="menu"
            ariaLabel={tx("Add collaborator", "إضافة متعاون")}
            disabled={busy}
            triggerClassName="btn ghost sm"
            panelStyle={{ minWidth: 220 }}
            trigger={<span>+ {tx("Add", "إضافة")}</span>}
          >
            {(close) => (
              <div role="none" style={{ display: "grid", gap: 2 }}>
                <input
                  type="search"
                  dir="auto"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={tx("Search teammates", "ابحث عن زميل")}
                  aria-label={tx("Search teammates", "ابحث عن زميل")}
                  style={{ height: 30, marginBottom: 4 }}
                />
                <div style={{ display: "grid", gap: 2, maxHeight: 280, overflowY: "auto" }}>
                  {candidates.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      role="menuitem"
                      className="btn sm ghost"
                      style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "flex-start" }}
                      onClick={() => {
                        close();
                        void run(() => api.post<Collaborator[]>(path, { userId: m.id }));
                      }}
                    >
                      <PresenceDot status={statusOf(m.id)} />
                      <span dir="auto">{m.name}</span>
                    </button>
                  ))}
                  {candidates.length === 0 && <div className="muted" style={{ fontSize: 12, padding: 6 }}>{tx("No one to add", "لا يوجد من يمكن إضافته")}</div>}
                </div>
              </div>
            )}
          </Popover>
        )}
      </div>
      {error && (
        <span role="alert" dir="auto" style={{ fontSize: 11, color: "var(--bad)" }}>
          {error}
        </span>
      )}
    </div>
  );
}
