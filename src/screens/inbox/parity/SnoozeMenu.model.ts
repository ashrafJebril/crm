/** respond.io parity: snooze presets (local time) and the custom-time check. */
export type SnoozePreset = "1h" | "3h" | "tomorrow" | "next_week";
export const SNOOZE_PRESETS: SnoozePreset[] = ["1h", "3h", "tomorrow", "next_week"];
/** The server accepts up to a year ahead and at least ~30 s in the future. */
export const SNOOZE_MAX_MS = 365 * 24 * 3600_000;
export const SNOOZE_MIN_MS = 60_000;

/** When a preset ends: +1h, +3h, tomorrow 09:00, next Monday 09:00 (a week on a Monday). */
export function snoozeUntil(preset: SnoozePreset, now: Date = new Date()): Date {
  const d = new Date(now.getTime());
  switch (preset) {
    case "1h":
      return new Date(now.getTime() + 3600_000);
    case "3h":
      return new Date(now.getTime() + 3 * 3600_000);
    case "tomorrow":
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      return d;
    case "next_week": {
      const days = ((8 - d.getDay()) % 7) || 7; // to next Monday
      d.setDate(d.getDate() + days);
      d.setHours(9, 0, 0, 0);
      return d;
    }
  }
}

/** Validates a `<input type="datetime-local">` value. */
export function customSnoozeError(value: string, now: Date = new Date()): "invalid" | "past" | "too_far" | null {
  if (!value) return "invalid";
  const t = new Date(value).getTime();
  if (Number.isNaN(t)) return "invalid";
  if (t - now.getTime() < SNOOZE_MIN_MS) return "past";
  if (t - now.getTime() > SNOOZE_MAX_MS) return "too_far";
  return null;
}

/** `datetime-local` value for a Date in local time (yyyy-MM-ddTHH:mm). */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** True while a conversation is snoozed. */
export function isSnoozed(snoozedUntil: string | Date | null | undefined, now: Date = new Date()): boolean {
  if (!snoozedUntil) return false;
  const t = new Date(snoozedUntil).getTime();
  return !Number.isNaN(t) && t > now.getTime();
}
