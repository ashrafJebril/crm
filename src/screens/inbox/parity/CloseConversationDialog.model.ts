/** respond.io parity: what the close dialog requires under Workspace.closingNoteMode. */
export type ClosingNoteMode = "off" | "optional" | "category_required" | "all_required";

export interface ClosingCategory {
  id: string;
  name: string;
  description: string | null;
  outcome: "won" | "lost" | "neutral" | string;
  lostStageKey: string | null;
  position?: number;
  archivedAt?: string | null;
}

export function normalizeMode(m: unknown): ClosingNoteMode {
  return m === "optional" || m === "category_required" || m === "all_required" ? m : "off";
}

export function closeRequirements(
  mode: ClosingNoteMode,
  input: { categoryId: string | null | undefined; summary: string | null | undefined },
): { showNotes: boolean; needsCategory: boolean; needsSummary: boolean; canSubmit: boolean } {
  const needsCategory = mode === "category_required" || mode === "all_required";
  const needsSummary = mode === "all_required";
  const hasCategory = !!input.categoryId;
  const hasSummary = !!input.summary?.trim();
  return {
    showNotes: mode !== "off",
    needsCategory,
    needsSummary,
    canSubmit: (!needsCategory || hasCategory) && (!needsSummary || hasSummary),
  };
}

/** The POST /conversations/:id/close body (empty fields left out). */
export function closeBody(categoryId: string | null | undefined, summary: string | null | undefined): { categoryId?: string; summary?: string } {
  const out: { categoryId?: string; summary?: string } = {};
  if (categoryId) out.categoryId = categoryId;
  const s = summary?.trim();
  if (s) out.summary = s;
  return out;
}
