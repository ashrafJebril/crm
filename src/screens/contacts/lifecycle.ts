/** Stored lifecycle values are lowercase; legacy rows may be capitalised. */
export const LIFECYCLES = ["lead", "customer", "churned", "patient", "blocked"];
const LABELS: Record<string, [string, string]> = {
  lead: ["Lead", "عميل محتمل"],
  customer: ["Customer", "عميل"],
  churned: ["Churned", "متوقف"],
  patient: ["Patient", "مريض"],
  blocked: ["Blocked", "محظور"],
};
/** Lowercases known lifecycle values (so a legacy "Lead" is "lead"); others pass through. */
export const normalizeLifecycle = (l: string): string => (l.toLowerCase() in LABELS ? l.toLowerCase() : l);
export const lifecycleLabel = (tx: (en: string, ar: string) => string, l: string): string => {
  const e = LABELS[l.toLowerCase()];
  return e ? tx(e[0], e[1]) : l;
};
/** The selectable values, plus the current one when it is not a known lifecycle. */
export const lifecycleOptions = (current: string): string[] => {
  const c = normalizeLifecycle(current);
  return LIFECYCLES.includes(c) || !c ? LIFECYCLES : [c, ...LIFECYCLES];
};

// ── respond.io parity: workspace lifecycle stages ────────────────────────

/** A workspace stage as `GET /lifecycle-stages` returns it. */
export interface LifecycleStage {
  id: string;
  key: string;
  name: string;
  emoji: string | null;
  description: string | null;
  position: number;
  /** active | lost */
  kind: string;
  isDefault: boolean;
  isWon: boolean;
  archived?: boolean;
}

/** Arabic names for the seeded stages while they still carry their default English name. */
const SEEDED_AR: Record<string, [string, string]> = {
  lead: ["New Lead", "عميل جديد"],
  hot_lead: ["Hot Lead", "عميل مهتم"],
  customer: ["Customer", "عميل"],
  churned: ["Churned", "متوقف"],
  blocked: ["Blocked", "محظور"],
  patient: ["Patient", "مريض"],
};

/** A stage's display name: a renamed stage shows its own name; an untouched seeded one is translated. */
export const stageName = (tx: (en: string, ar: string) => string, s: Pick<LifecycleStage, "key" | "name">): string => {
  const seeded = SEEDED_AR[s.key];
  return seeded && seeded[0].toLowerCase() === s.name.trim().toLowerCase() ? tx(seeded[0], seeded[1]) : s.name;
};

/** Find a stage by key: exact, then case-insensitive (legacy "Lead"). */
export const findStage = (stages: LifecycleStage[] | null | undefined, key: string | null | undefined): LifecycleStage | undefined => {
  if (!stages || !key) return undefined;
  return stages.find((s) => s.key === key) ?? stages.find((s) => s.key.toLowerCase() === key.toLowerCase());
};

/** Label for a stored lifecycle value: the workspace stage (with emoji), else the static label. */
export const stageLabel = (
  tx: (en: string, ar: string) => string,
  stages: LifecycleStage[] | null | undefined,
  key: string | null | undefined,
  opts: { emoji?: boolean } = {},
): string => {
  if (!key) return "";
  const s = findStage(stages, key);
  if (!s) return lifecycleLabel(tx, key);
  const name = stageName(tx, s);
  return opts.emoji !== false && s.emoji ? `${s.emoji} ${name}` : name;
};

/** Active then lost, each by position; archived stages dropped. */
export const groupStages = (stages: LifecycleStage[] | null | undefined): { active: LifecycleStage[]; lost: LifecycleStage[] } => {
  const live = (stages ?? []).filter((s) => !s.archived).sort((a, b) => a.position - b.position);
  return { active: live.filter((s) => s.kind !== "lost"), lost: live.filter((s) => s.kind === "lost") };
};

/**
 * Picker values: the workspace stages (active, then lost), plus the current
 * value when it is not one of them. Without stages (fetch failed) the static list.
 */
export const stageOptions = (stages: LifecycleStage[] | null | undefined, current: string): string[] => {
  const { active, lost } = groupStages(stages);
  const keys = [...active, ...lost].map((s) => s.key);
  if (!keys.length) return lifecycleOptions(current);
  if (!current || findStage([...active, ...lost], current)) return keys;
  return [current, ...keys];
};

/** The stored value mapped to its stage key (legacy "Lead" → "lead"). */
export const canonicalStageKey = (stages: LifecycleStage[] | null | undefined, v: string): string =>
  findStage(stages, v)?.key ?? normalizeLifecycle(v);

/** The workspace default stage key (new contacts), else "lead". */
export const defaultStageKey = (stages: LifecycleStage[] | null | undefined): string =>
  groupStages(stages).active.find((s) => s.isDefault)?.key ?? groupStages(stages).active[0]?.key ?? "lead";

/** Move `key` one place up (-1) or down (+1) inside `keys`; unchanged at the ends. */
export const moveKey = (keys: string[], key: string, dir: -1 | 1): string[] => {
  const i = keys.indexOf(key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= keys.length) return keys;
  const out = [...keys];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
};

/** One `GET /contacts/:id/lifecycle-history` row. */
export interface LifecycleHistoryRow {
  id: string;
  from: string | null;
  to: string | null;
  fromName: string | null;
  toName: string | null;
  fromEmoji: string | null;
  toEmoji: string | null;
  actor: { type: string; id: string | null; name: string | null };
  conversationId: string | null;
  adReferralId: string | null;
  at: string;
}

/** Who made a lifecycle change, as the history list says it ("by Noor", "by the AI agent"). */
export const lifecycleActorLabel = (tx: (en: string, ar: string) => string, actor: LifecycleHistoryRow["actor"]): string => {
  switch (actor.type) {
    case "user": return actor.name ? tx(`by ${actor.name}`, `بواسطة ${actor.name}`) : tx("by a team member", "بواسطة أحد الفريق");
    case "ai": return tx("by the AI agent", "بواسطة الوكيل الذكي");
    case "workflow": return tx("by a workflow", "بواسطة الأتمتة");
    case "api": return tx("via the API", "عبر الواجهة البرمجية");
    case "import": return tx("by an import", "عبر الاستيراد");
    default: return tx("by the system", "بواسطة النظام");
  }
};
