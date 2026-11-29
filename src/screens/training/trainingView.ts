import type { Tx } from "@/lib/tx";
import type { Flag } from "./trainingApi";

/** Open flags first, then the rest; newest first within each group. Does not mutate. */
export function sortFlags(flags: Flag[]): Flag[] {
  const rank = (f: Flag) => (f.status === "open" ? 0 : 1);
  return [...flags].sort((a, b) => rank(a) - rank(b) || Date.parse(b.created_at) - Date.parse(a.created_at));
}

export function flagStatusLabel(status: Flag["status"], tx: Tx): string {
  switch (status) {
    case "open":
      return tx("Open", "مفتوح");
    case "trained":
      return tx("Trained", "تم التدريب");
    case "dismissed":
      return tx("Dismissed", "تم التجاهل");
    case "promoted":
      return tx("Promoted", "تمت الترقية");
  }
}

/** Longest correct reply l accepts. */
export const CORRECT_REPLY_MAX = 4000;
/** Longest drafted rule l accepts. */
export const RULE_MAX = 1000;
