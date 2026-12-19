import type { Tx } from "@/lib/tx";

/**
 * Who a staff (outbound "human") message bubble names (pure).
 *
 * The bubble used to show the VIEWER's name on every staff message, so a
 * colleague's reply read as one's own. `Message.sentById` (SP-11) names the
 * member who sent it from the inbox; a removed member's id stays and reads
 * as "Former member". Older rows, automations and campaigns carry no sender:
 * those get a neutral label, never the viewer's name.
 */
export interface SenderMember {
  id: string;
  name: string;
  color?: string;
}

export interface BubbleSender {
  name: string;
  /** Avatar hue (TeamMember.color); a neutral default when unknown. */
  color: string;
  /** The member's id when known (presence dot). */
  userId: string | null;
}

export const NEUTRAL_COLOR = "220";

export function bubbleSender(
  m: { from: string; sentById?: string | null; agent?: string | null },
  team: readonly SenderMember[] | null | undefined,
  tx: Tx,
): BubbleSender {
  if (m.from === "ai") return { name: tx("AI Agent", "الوكيل الذكي"), color: NEUTRAL_COLOR, userId: null };
  const id = m.sentById ?? null;
  if (id) {
    const member = (team ?? []).find((t) => t.id === id);
    if (member) return { name: member.name, color: member.color ?? NEUTRAL_COLOR, userId: member.id };
    // Team still loading → neutral for now; loaded and absent → a former member.
    return team && team.length
      ? { name: tx("Former member", "عضو سابق"), color: NEUTRAL_COLOR, userId: id }
      : { name: tx("Team member", "عضو الفريق"), color: NEUTRAL_COLOR, userId: id };
  }
  const agent = (m.agent ?? "").toLowerCase();
  if (agent.includes("workflow")) return { name: tx("Workflow", "مسار أتمتة"), color: NEUTRAL_COLOR, userId: null };
  if (agent.includes("campaign") || agent.includes("broadcast")) {
    return { name: tx("Campaign", "حملة"), color: NEUTRAL_COLOR, userId: null };
  }
  return { name: tx("Team", "الفريق"), color: NEUTRAL_COLOR, userId: null };
}
