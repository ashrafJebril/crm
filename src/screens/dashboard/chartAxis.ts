const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Labels under the chart, spread evenly so each sits under its own point.
 * A week names every day; a longer window shows seven dates across it.
 */
export function chartAxisLabels(days: string[]): string[] {
  const at = (iso: string) => new Date(iso + "T00:00:00Z");
  if (days.length <= 7) return days.map((d) => DAY_LABELS[at(d).getUTCDay()] ?? "");
  return Array.from({ length: 7 }, (_, i) => {
    const dt = at(days[Math.round((i * (days.length - 1)) / 6)]!);
    return `${dt.getUTCDate()} ${MONTH_LABELS[dt.getUTCMonth()]}`;
  });
}
