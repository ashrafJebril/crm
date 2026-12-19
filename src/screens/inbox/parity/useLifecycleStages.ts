import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useFetch } from "@/api/useFetch";
import type { LifecycleStage } from "@/screens/contacts/lifecycle";

export type { LifecycleStage } from "@/screens/contacts/lifecycle";

/** The workspace's live stages (cached and shared by every picker). */
export const LIFECYCLE_STAGES_PATH = "/lifecycle-stages";
/** The settings list (archived included). */
export const LIFECYCLE_STAGES_ALL_PATH = "/lifecycle-stages?includeArchived=1";

/**
 * respond.io parity: the workspace lifecycle stages, fetched once and cached
 * for a minute. `stages` is null while loading or when the fetch failed —
 * callers then fall back to the static labels in contacts/lifecycle.ts.
 */
export function useLifecycleStages(): {
  stages: LifecycleStage[] | null;
  loading: boolean;
  error: string | null;
  refetch: () => Promise<void>;
} {
  const r = useFetch<LifecycleStage[]>(LIFECYCLE_STAGES_PATH, { staleMs: 60_000 });
  return {
    stages: r.error || !Array.isArray(r.data) ? null : r.data,
    loading: r.loading,
    error: r.error,
    refetch: r.refetch,
  };
}

/** Invalidate every cached stage list (after a settings edit). */
export function useInvalidateLifecycleStages(): () => Promise<void> {
  const qc = useQueryClient();
  return useCallback(async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: [LIFECYCLE_STAGES_PATH] }),
      qc.invalidateQueries({ queryKey: [LIFECYCLE_STAGES_ALL_PATH] }),
    ]);
  }, [qc]);
}
