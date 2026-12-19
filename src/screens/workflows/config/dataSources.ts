// Workspace data the builder's pickers read. Every source degrades to an
// empty list when its endpoint is missing or not permitted, so the forms
// fall back to free text instead of breaking.
import { useFetch } from "@/api/useFetch";
import type { CustomFieldDef, TeamMember } from "@/lib/types";
import type { Workflow } from "../types";

export interface LifecycleStageOption {
  key: string;
  name: string;
  kind?: string;
}

export function useLifecycleStages(): LifecycleStageOption[] {
  const { data } = useFetch<LifecycleStageOption[]>("/lifecycle-stages");
  return Array.isArray(data) ? data : [];
}

export function useCustomFieldDefs(): CustomFieldDef[] {
  const { data } = useFetch<CustomFieldDef[]>("/custom-fields");
  return Array.isArray(data) ? data.filter((d) => !d.archivedAt) : [];
}

export function useTeamMembers(): TeamMember[] {
  const { data } = useFetch<TeamMember[]>("/team");
  return Array.isArray(data) ? data : [];
}

export interface TeamOption {
  id: string;
  name: string;
}

export function useTeams(): TeamOption[] {
  const { data } = useFetch<TeamOption[] | { items: TeamOption[] }>("/teams");
  if (Array.isArray(data)) return data;
  return data && Array.isArray((data as { items?: TeamOption[] }).items) ? (data as { items: TeamOption[] }).items : [];
}

export interface ClosingCategoryOption {
  id: string;
  name: string;
}

export function useClosingCategories(): ClosingCategoryOption[] {
  const { data } = useFetch<ClosingCategoryOption[]>("/closing-categories");
  return Array.isArray(data) ? data : [];
}

/** Active workflows with the Manual trigger (targets of trigger_workflow). */
export function useManualWorkflows(excludeId: string | null): Workflow[] {
  const { data } = useFetch<Workflow[]>("/workflows");
  return (Array.isArray(data) ? data : []).filter((w) => w.triggerType === "manual" && w.id !== excludeId);
}
