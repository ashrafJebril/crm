/**
 * `date_time`: is "now" inside the configured business hours / date range,
 * in the step's time zone? Wall-clock comparisons through Intl, so DST
 * transitions need no special handling (09:00 is 09:00 local either side).
 */
import { DateTimeConfig, TimeRange, Weekday, WEEKDAYS } from "../workflow-steps";
import { StepOutcome } from "./step-outcome";

export interface LocalClock {
  weekday: Weekday;
  /** Minutes since local midnight. */
  minutes: number;
  /** "YYYY-MM-DDTHH:mm" local. */
  stamp: string;
}

const WEEKDAY_BY_SHORT: Record<string, Weekday> = { Mon: "mon", Tue: "tue", Wed: "wed", Thu: "thu", Fri: "fri", Sat: "sat", Sun: "sun" };

export function localClock(now: Date, timeZone: string): LocalClock {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return {
    weekday: WEEKDAY_BY_SHORT[get("weekday")] ?? "mon",
    minutes: Number(hour) * 60 + Number(get("minute")),
    stamp: `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}`,
  };
}

const toMinutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const prevDay = (d: Weekday): Weekday => WEEKDAYS[(WEEKDAYS.indexOf(d) + 6) % 7];

/** Inside a [from, to) range on `day`; a range with to < from spans midnight into the next day. */
function inRanges(ranges: TimeRange[] | undefined, minutes: number, part: "same" | "spill"): boolean {
  for (const r of ranges ?? []) {
    const from = toMinutes(r.from);
    const to = toMinutes(r.to);
    if (to > from) {
      if (part === "same" && minutes >= from && minutes < to) return true;
    } else if (part === "same" ? minutes >= from : minutes < to) {
      return true;
    }
  }
  return false;
}

export function isWithinSchedule(config: DateTimeConfig, now: Date): boolean {
  const clock = localClock(now, config.timezone);
  if (config.mode === "date_range") {
    return clock.stamp >= config.from && clock.stamp < config.to;
  }
  const hours = config.hours ?? {};
  return inRanges(hours[clock.weekday], clock.minutes, "same") || inRanges(hours[prevDay(clock.weekday)], clock.minutes, "spill");
}

export function executeDateTime(config: DateTimeConfig, now: Date = new Date()): StepOutcome {
  const clock = localClock(now, config.timezone);
  const inside = isWithinSchedule(config, now);
  return { output: { inside, localTime: clock.stamp, weekday: clock.weekday, timezone: config.timezone }, failed: !inside };
}
