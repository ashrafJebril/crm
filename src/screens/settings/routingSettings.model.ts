/** respond.io parity (parity:routing): pure helpers for the Teams and Conversations settings tabs. */

export const AUTO_CLOSE_MIN_MINUTES = 30;
export const AUTO_CLOSE_MAX_MINUTES = 20160;

export type DurationUnit = "minutes" | "hours" | "days";
const UNIT_MINUTES: Record<DurationUnit, number> = { minutes: 1, hours: 60, days: 1440 };

/** The largest whole unit for a stored minute count (90 → 90 min, 120 → 2 h, 2880 → 2 d). */
export function minutesToDuration(minutes: number): { value: number; unit: DurationUnit } {
  if (minutes > 0 && minutes % 1440 === 0) return { value: minutes / 1440, unit: "days" };
  if (minutes > 0 && minutes % 60 === 0) return { value: minutes / 60, unit: "hours" };
  return { value: minutes, unit: "minutes" };
}

export function durationToMinutes(value: number, unit: DurationUnit): number {
  return Math.round(value * UNIT_MINUTES[unit]);
}

/** null when valid; otherwise an error code the tab turns into a message. */
export function autoCloseError(value: number, unit: DurationUnit): "invalid" | "too_short" | "too_long" | null {
  if (!Number.isFinite(value) || value <= 0) return "invalid";
  const m = durationToMinutes(value, unit);
  if (m < AUTO_CLOSE_MIN_MINUTES) return "too_short";
  if (m > AUTO_CLOSE_MAX_MINUTES) return "too_long";
  return null;
}

export type TeamAssignmentMode = "manual" | "round_robin" | "least_open";
export const TEAM_ASSIGNMENT_MODES: TeamAssignmentMode[] = ["manual", "round_robin", "least_open"];

/** "" / blank → null (no cap); else an integer 1..10000, or "invalid". */
export function parseMaxOpen(raw: string): number | null | "invalid" {
  const s = raw.trim();
  if (!s) return null;
  if (!/^\d+$/.test(s)) return "invalid";
  const n = Number(s);
  return n >= 1 && n <= 10000 ? n : "invalid";
}

/** Toggle a user id in a member list, keeping order stable. */
export function toggleMember(ids: string[], userId: string): string[] {
  return ids.includes(userId) ? ids.filter((x) => x !== userId) : [...ids, userId];
}

/** True when the two member lists hold the same ids (order ignored). */
export function sameMembers(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}
