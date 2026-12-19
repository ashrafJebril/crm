import { useCallback, useEffect } from "react";
import { useFetch } from "@/api/useFetch";
import { useRealtime } from "@/api/useRealtime";
import {
  applyPresence,
  PRESENCE_EVENT,
  PRESENCE_PATH,
  startPresenceHeartbeat,
  toPresenceMap,
  type PresenceEntry,
  type PresenceMap,
  type PresenceStatus,
} from "@/api/presence";

/**
 * respond.io parity: live agent presence. Loads GET /team/presence once
 * (shared cache), merges `presence.updated` pushes into it, and keeps this
 * browser's own heartbeat running while mounted (one loop app-wide).
 *
 * `heartbeat: false` only reads (e.g. a settings screen that should not
 * count as activity).
 */
export function usePresence(opts: { heartbeat?: boolean } = {}): {
  presence: PresenceMap;
  statusOf: (userId: string | null | undefined) => PresenceStatus;
  loading: boolean;
} {
  const q = useFetch<PresenceEntry[] | PresenceMap>(PRESENCE_PATH, { staleMs: 60_000 });
  const { setData } = q;
  const heartbeat = opts.heartbeat !== false;

  useEffect(() => {
    if (!heartbeat) return;
    return startPresenceHeartbeat();
  }, [heartbeat]);

  useRealtime<Partial<PresenceEntry>>(PRESENCE_EVENT, (p) => {
    setData((prev) => {
      const map = Array.isArray(prev) ? toPresenceMap(prev) : (prev ?? {});
      const next = applyPresence(map as PresenceMap, p);
      return next === map && !Array.isArray(prev) ? prev : next;
    });
  });

  const raw = q.data;
  const presence: PresenceMap = Array.isArray(raw) ? toPresenceMap(raw) : ((raw as PresenceMap | null) ?? {});
  const statusOf = useCallback(
    (userId: string | null | undefined): PresenceStatus => (userId ? presence[userId]?.status ?? "offline" : "offline"),
    [presence],
  );
  return { presence, statusOf, loading: q.loading };
}
