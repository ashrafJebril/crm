import type { PresenceStatus } from "@/api/presence";

/** respond.io parity: the assign menu's search, ordering and AI state. */
export interface AssignableMember {
  id: string;
  name: string;
  initials?: string;
  color?: string;
  role?: string;
}
export interface AssignableTeam {
  id: string;
  name: string;
  assignmentMode?: string;
  memberIds?: string[];
}

/** `{ target }` bodies for POST /conversations/:id/assign. */
export type AssignTarget =
  | { type: "user"; userId: string }
  | { type: "team"; teamId: string }
  | { type: "ai" }
  | { type: "unassign" };

const norm = (s: string) => s.toLocaleLowerCase().normalize("NFKD").replace(/[\u064B-\u065F\u0670]/g, "").trim();

/** Case/diacritic-insensitive search; viewers never receive conversations. */
export function filterAssignOptions<M extends AssignableMember, T extends AssignableTeam>(
  members: M[],
  teams: T[],
  query: string,
): { members: M[]; teams: T[] } {
  const q = norm(query);
  const eligible = members.filter((m) => (m.role ?? "").toLowerCase() !== "viewer");
  if (!q) return { members: eligible, teams };
  return { members: eligible.filter((m) => norm(m.name).includes(q)), teams: teams.filter((t) => norm(t.name).includes(q)) };
}

const RANK: Record<PresenceStatus, number> = { online: 0, away: 1, offline: 2 };

/** Me first, then online, away, offline; by name within each. */
export function sortByPresence<M extends AssignableMember>(members: M[], statusOf: (id: string) => PresenceStatus, meId?: string | null): M[] {
  return [...members].sort((a, b) => {
    if (meId && (a.id === meId) !== (b.id === meId)) return a.id === meId ? -1 : 1;
    const r = RANK[statusOf(a.id)] - RANK[statusOf(b.id)];
    return r !== 0 ? r : a.name.localeCompare(b.name);
  });
}

/** The AI agent is handling the thread: switched on and not paused by a person. */
export function isAiHandling(conv: { aiEnabled?: boolean | null; aiPausedAt?: string | Date | null } | null | undefined): boolean {
  return !!conv?.aiEnabled && !conv.aiPausedAt;
}

/** Who the conversation is with, for the trigger label. */
export function assigneeLabel(
  conv: { assigneeId?: string | null; aiEnabled?: boolean | null; aiPausedAt?: string | Date | null },
  members: AssignableMember[],
  tx: (en: string, ar: string) => string,
  aiName?: string,
): string {
  if (conv.assigneeId) return members.find((m) => m.id === conv.assigneeId)?.name ?? tx("Assigned", "مُسنَدة");
  if (isAiHandling(conv)) return aiName || tx("AI agent", "الوكيل الذكي");
  return tx("Unassigned", "غير مُسنَدة");
}
