/**
 * respond.io parity (parity:routing): agent presence.
 *
 * The server keeps User.status (online | away | offline) from socket
 * connects/disconnects and a `presence.heartbeat` message; it pushes
 * `presence.updated` to the workspace room. This module holds the pure
 * logic (merging updates, deciding when to heartbeat) and the app-wide
 * heartbeat loop (reference-counted: every usePresence() caller shares one).
 */
import { ensureSocket } from "./realtime";

export type PresenceStatus = "online" | "away" | "offline";
export interface PresenceEntry {
  userId: string;
  status: PresenceStatus;
  lastSeenAt: string | null;
}
export type PresenceMap = Record<string, PresenceEntry>;

export const PRESENCE_PATH = "/team/presence";
export const PRESENCE_EVENT = "presence.updated";
export const HEARTBEAT_EVENT = "presence.heartbeat";
/** The server marks an agent away after 5 minutes without a heartbeat. */
export const HEARTBEAT_MS = 60_000;
/** An agent who did nothing for this long stops heartbeating (→ away). */
export const IDLE_MS = 5 * 60_000;

export function normalizeStatus(s: unknown): PresenceStatus {
  return s === "online" || s === "away" ? s : "offline";
}

/** Builds the map from GET /team/presence. */
export function toPresenceMap(list: ReadonlyArray<Partial<PresenceEntry>> | null | undefined): PresenceMap {
  const out: PresenceMap = {};
  for (const e of list ?? []) {
    if (!e?.userId) continue;
    out[e.userId] = { userId: e.userId, status: normalizeStatus(e.status), lastSeenAt: e.lastSeenAt ?? null };
  }
  return out;
}

/** Merges one `presence.updated` payload (ignores malformed ones; same object when unchanged). */
export function applyPresence(map: PresenceMap, p: Partial<PresenceEntry> | null | undefined): PresenceMap {
  if (!p?.userId) return map;
  const next: PresenceEntry = { userId: p.userId, status: normalizeStatus(p.status), lastSeenAt: p.lastSeenAt ?? null };
  const prev = map[p.userId];
  if (prev && prev.status === next.status && prev.lastSeenAt === next.lastSeenAt) return map;
  return { ...map, [p.userId]: next };
}

/** Heartbeat only while the tab is visible and the agent was active recently. */
export function shouldHeartbeat(lastActivityAt: number, now: number, visible: boolean): boolean {
  return visible && now - lastActivityAt < IDLE_MS;
}

/** The dot colour token of a status. */
export function presenceColor(status: PresenceStatus | undefined): string {
  if (status === "online") return "var(--ok)";
  if (status === "away") return "var(--warn)";
  return "var(--ink-4, var(--ink-3))";
}

export function presenceLabel(status: PresenceStatus | undefined, tx: (en: string, ar: string) => string): string {
  if (status === "online") return tx("Online", "متصل");
  if (status === "away") return tx("Away", "بعيد");
  return tx("Offline", "غير متصل");
}

// ── the app-wide heartbeat loop ──────────────────────────────────────────

let refs = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let lastActivity = Date.now();
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "scroll", "focus"] as const;
const markActive = () => {
  lastActivity = Date.now();
};

function beat(): void {
  const visible = typeof document === "undefined" || document.visibilityState !== "hidden";
  if (!shouldHeartbeat(lastActivity, Date.now(), visible)) return;
  try {
    ensureSocket().emit(HEARTBEAT_EVENT);
  } catch {
    /* no socket yet: the next tick retries */
  }
}

/** Starts (or joins) the heartbeat loop; call the returned function to leave it. */
export function startPresenceHeartbeat(): () => void {
  refs++;
  if (refs === 1) {
    lastActivity = Date.now();
    if (typeof window !== "undefined") {
      for (const e of ACTIVITY_EVENTS) window.addEventListener(e, markActive, { passive: true });
    }
    beat();
    timer = setInterval(beat, HEARTBEAT_MS);
  }
  let left = false;
  return () => {
    if (left) return;
    left = true;
    refs = Math.max(0, refs - 1);
    if (refs === 0) {
      if (timer) clearInterval(timer);
      timer = null;
      if (typeof window !== "undefined") {
        for (const e of ACTIVITY_EVENTS) window.removeEventListener(e, markActive);
      }
    }
  };
}
