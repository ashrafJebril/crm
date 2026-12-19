import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "@/api/client";
import { useFetch } from "@/api/useFetch";
import { usePermissions, NO_PERMISSION_AR, NO_PERMISSION_EN } from "@/auth/usePermissions";
import { makeTx, type Tx } from "@/lib/tx";
import { useTweaks } from "@/tweaks/context";
import { TEAMS_PATH } from "@/screens/inbox/parity/AssignMenu";
import { filterAssignOptions, type AssignableMember } from "@/screens/inbox/parity/AssignMenu.model";
import { PresenceDot } from "@/screens/inbox/parity/PresenceDot";
import { usePresence } from "@/screens/inbox/parity/usePresence";
import { ErrorRow, Field, SettingsCard, StatusToast, inputStyle } from "./form";
import { TEAM_ASSIGNMENT_MODES, parseMaxOpen, sameMembers, toggleMember, type TeamAssignmentMode } from "./routingSettings.model";

export interface Team {
  id: string;
  name: string;
  description: string | null;
  assignmentMode: TeamAssignmentMode;
  onlineOnly: boolean;
  maxOpen: number | null;
  memberIds: string[];
  members: { userId: string; name: string; initials: string; color: string; status: string; lastSeenAt: string | null }[];
}

interface Draft {
  name: string;
  description: string;
  assignmentMode: TeamAssignmentMode;
  onlineOnly: boolean;
  maxOpen: string;
  memberIds: string[];
}
const EMPTY: Draft = { name: "", description: "", assignmentMode: "round_robin", onlineOnly: false, maxOpen: "", memberIds: [] };

const MODE_LABEL: Record<TeamAssignmentMode, { en: string; ar: string; hintEn: string; hintAr: string }> = {
  manual: { en: "Manual (team queue)", ar: "يدوي (طابور الفريق)", hintEn: "Conversations wait in the team queue for someone to pick them.", hintAr: "تنتظر المحادثات في طابور الفريق حتى يأخذها أحد." },
  round_robin: { en: "Round robin", ar: "بالتناوب", hintEn: "Members take turns.", hintAr: "يتناوب الأعضاء على المحادثات." },
  least_open: { en: "Fewest open conversations", ar: "الأقل محادثات مفتوحة", hintEn: "The member with the fewest open conversations.", hintAr: "العضو صاحب أقل عدد من المحادثات المفتوحة." },
};

function errorText(e: unknown, tx: Tx): string {
  if (e instanceof ApiError) return e.status === 403 ? tx(NO_PERMISSION_EN, NO_PERMISSION_AR) : e.message;
  return tx("Request failed", "فشل الطلب");
}

const toDraft = (t: Team): Draft => ({
  name: t.name,
  description: t.description ?? "",
  assignmentMode: t.assignmentMode,
  onlineOnly: t.onlineOnly,
  maxOpen: t.maxOpen == null ? "" : String(t.maxOpen),
  memberIds: [...t.memberIds],
});

/**
 * respond.io parity: Settings → Teams. Teams group members; assigning a
 * conversation to a team picks a member by the team's rule (round robin or
 * fewest open), optionally only online members and under a per-member cap.
 */
export function TeamsTab() {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const { can, loading } = usePermissions();
  const canView = can("conversations.view");
  const canEdit = can("members.update");
  const teams = useFetch<Team[]>(canView ? TEAMS_PATH : null);
  const people = useFetch<AssignableMember[]>(canView ? "/team" : null, { staleMs: 60_000 });
  const { statusOf } = usePresence({ heartbeat: false });
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(id);
  }, [toast]);

  const candidates = useMemo(() => filterAssignOptions(people.data ?? [], [], query).members, [people.data, query]);

  if (loading) return null;
  if (!canView) {
    return (
      <SettingsCard title={tx("Teams", "الفرق")}>
        <div className="muted" style={{ fontSize: 13 }}>{tx(NO_PERMISSION_EN, NO_PERMISSION_AR)}</div>
      </SettingsCard>
    );
  }

  const maxOpen = parseMaxOpen(draft.maxOpen);
  const valid = !!draft.name.trim() && maxOpen !== "invalid";

  const save = async () => {
    if (!valid) return;
    setBusy(true);
    setError(null);
    const fields = {
      name: draft.name.trim(),
      description: draft.description.trim() || null,
      assignmentMode: draft.assignmentMode,
      onlineOnly: draft.onlineOnly,
      maxOpen,
    };
    try {
      if (editing === "new") {
        await api.post<Team>(TEAMS_PATH, { ...fields, userIds: draft.memberIds });
      } else if (editing) {
        await api.patch<Team>(`${TEAMS_PATH}/${editing}`, fields);
        const before = teams.data?.find((x) => x.id === editing);
        if (!before || !sameMembers(before.memberIds, draft.memberIds)) {
          await api.put<Team>(`${TEAMS_PATH}/${editing}/members`, { userIds: draft.memberIds });
        }
      }
      setEditing(null);
      setToast(tx("Team saved", "تم حفظ الفريق"));
      await teams.refetch();
    } catch (e) {
      setError(errorText(e, tx));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (team: Team) => {
    if (!window.confirm(tx(`Delete the team "${team.name}"? Its conversations stay assigned to their members.`, `حذف الفريق "${team.name}"؟ تبقى محادثاته مسندة إلى أعضائها.`))) return;
    setBusy(true);
    setError(null);
    try {
      await api.delete(`${TEAMS_PATH}/${team.id}`);
      setToast(tx("Team deleted", "تم حذف الفريق"));
      await teams.refetch();
    } catch (e) {
      setError(errorText(e, tx));
    } finally {
      setBusy(false);
    }
  };

  const form = (
    <div style={{ display: "grid", gap: 10, padding: 12, border: "1px solid var(--line-soft)", borderRadius: 10 }}>
      <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
        <Field label={tx("Name", "الاسم")}>
          <input dir="auto" style={inputStyle} value={draft.name} maxLength={100} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </Field>
        <Field label={tx("Description", "الوصف")}>
          <input dir="auto" style={inputStyle} value={draft.description} maxLength={1000} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
        </Field>
        <Field label={tx("Assignment", "طريقة الإسناد")} hint={tx(MODE_LABEL[draft.assignmentMode].hintEn, MODE_LABEL[draft.assignmentMode].hintAr)}>
          <select style={inputStyle} value={draft.assignmentMode} onChange={(e) => setDraft({ ...draft, assignmentMode: e.target.value as TeamAssignmentMode })}>
            {TEAM_ASSIGNMENT_MODES.map((m) => (
              <option key={m} value={m}>
                {tx(MODE_LABEL[m].en, MODE_LABEL[m].ar)}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label={tx("Max open per member", "الحد الأقصى للمحادثات المفتوحة لكل عضو")}
          hint={maxOpen === "invalid" ? tx("A whole number from 1 to 10000, or empty", "رقم صحيح من 1 إلى 10000 أو اتركه فارغًا") : tx("Empty = no limit", "فارغ = بلا حد")}
        >
          <input
            inputMode="numeric"
            style={{ ...inputStyle, borderColor: maxOpen === "invalid" ? "var(--bad)" : undefined }}
            value={draft.maxOpen}
            aria-invalid={maxOpen === "invalid"}
            onChange={(e) => setDraft({ ...draft, maxOpen: e.target.value })}
          />
        </Field>
      </div>
      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
        <input type="checkbox" checked={draft.onlineOnly} onChange={(e) => setDraft({ ...draft, onlineOnly: e.target.checked })} />
        {tx("Only assign to online members", "الإسناد للأعضاء المتصلين فقط")}
      </label>
      <Field label={tx(`Members (${draft.memberIds.length})`, `الأعضاء (${draft.memberIds.length})`)}>
        <input
          type="search"
          dir="auto"
          style={inputStyle}
          value={query}
          placeholder={tx("Search teammates", "ابحث عن زميل")}
          onChange={(e) => setQuery(e.target.value)}
        />
      </Field>
      <div role="group" aria-label={tx("Members", "الأعضاء")} style={{ display: "grid", gap: 2, maxHeight: 240, overflowY: "auto" }}>
        {candidates.map((m) => (
          <label key={m.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, padding: "3px 4px" }}>
            <input type="checkbox" checked={draft.memberIds.includes(m.id)} onChange={() => setDraft({ ...draft, memberIds: toggleMember(draft.memberIds, m.id) })} />
            <PresenceDot status={statusOf(m.id)} />
            <span dir="auto">{m.name}</span>
          </label>
        ))}
        {candidates.length === 0 && <span className="muted" style={{ fontSize: 12 }}>{tx("No teammates found", "لا يوجد زملاء")}</span>}
      </div>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setEditing(null)}>
          {tx("Cancel", "إلغاء")}
        </button>
        <button type="button" className="btn primary sm" disabled={busy || !valid} onClick={() => void save()}>
          {busy ? tx("Saving…", "جارٍ الحفظ…") : tx("Save", "حفظ")}
        </button>
      </div>
    </div>
  );

  const list = teams.data ?? [];
  return (
    <>
      <ErrorRow message={error} />
      <SettingsCard
        title={tx("Teams", "الفرق")}
        description={tx(
          "Group members into teams. A conversation assigned to a team goes to a member by the team's rule.",
          "اجمع الأعضاء في فرق. المحادثة المسندة إلى فريق تذهب إلى أحد أعضائه حسب قاعدة الفريق.",
        )}
        footer={
          canEdit && editing === null ? (
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                setDraft(EMPTY);
                setQuery("");
                setEditing("new");
              }}
            >
              + {tx("New team", "فريق جديد")}
            </button>
          ) : undefined
        }
      >
        {editing === "new" && form}
        {list.map((team) =>
          editing === team.id ? (
            <div key={team.id}>{form}</div>
          ) : (
            <div key={team.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 0", borderBottom: "1px solid var(--line-soft)" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div dir="auto" style={{ fontSize: 13, fontWeight: 500 }}>
                  {team.name}
                </div>
                <div className="muted" style={{ fontSize: 12 }}>
                  {tx(MODE_LABEL[team.assignmentMode]?.en ?? team.assignmentMode, MODE_LABEL[team.assignmentMode]?.ar ?? team.assignmentMode)}
                  {team.onlineOnly ? ` · ${tx("online only", "المتصلون فقط")}` : ""}
                  {team.maxOpen != null ? ` · ${tx(`max ${team.maxOpen} open`, `حد ${team.maxOpen} مفتوحة`)}` : ""}
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 4 }}>
                  {team.members.map((m) => (
                    <span key={m.userId} className="badge" style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11 }}>
                      <PresenceDot status={statusOf(m.userId)} size={6} />
                      <span dir="auto">{m.name}</span>
                    </span>
                  ))}
                  {team.members.length === 0 && <span className="muted" style={{ fontSize: 11 }}>{tx("No members", "لا يوجد أعضاء")}</span>}
                </div>
              </div>
              {canEdit && editing === null && (
                <>
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={busy}
                    onClick={() => {
                      setDraft(toDraft(team));
                      setQuery("");
                      setEditing(team.id);
                    }}
                  >
                    {tx("Edit", "تعديل")}
                  </button>
                  <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void remove(team)}>
                    {tx("Delete", "حذف")}
                  </button>
                </>
              )}
            </div>
          ),
        )}
        {list.length === 0 && editing !== "new" && !teams.loading && (
          <div className="muted" style={{ fontSize: 13 }}>{tx("No teams yet", "لا توجد فرق بعد")}</div>
        )}
      </SettingsCard>
      <StatusToast message={toast} />
    </>
  );
}
