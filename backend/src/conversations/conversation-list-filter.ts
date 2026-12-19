import type { Prisma } from "@prisma/client";

/** GET /conversations filters (SP-19 channel + respond.io parity). */
export interface ConversationListFilter {
  channelIds?: string[];
  /** Only conversations of this team. */
  teamId?: string;
  /** "me": only conversations the viewer collaborates on. */
  collaborator?: string;
  /** "only": snoozed now; "exclude": not snoozed (or the snooze is due). */
  snoozed?: string;
}

/**
 * The parity filters as extra Prisma conditions (ANDed with the viewer's
 * scope by the caller). Unknown values are ignored, so a stale client never
 * empties the inbox.
 */
export function parityListWhere(
  filter: ConversationListFilter,
  viewerUserId: string | null,
  now: Date = new Date(),
): Prisma.ConversationWhereInput[] {
  const out: Prisma.ConversationWhereInput[] = [];
  const teamId = typeof filter.teamId === "string" ? filter.teamId.trim() : "";
  if (teamId) out.push({ teamId });
  if (filter.collaborator === "me" && viewerUserId) {
    out.push({ collaborators: { some: { userId: viewerUserId } } });
  }
  if (filter.snoozed === "only") out.push({ snoozedUntil: { gt: now } });
  if (filter.snoozed === "exclude") out.push({ OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }] });
  return out;
}

const CLOSED = ["resolved", "closed"];
const OPEN = ["human", "pending_customer"];

/**
 * respond.io parity: which state-machine transition a PATCH status change is.
 * "close": to resolved/closed from anything else; "open": to an open status
 * from a closed one (or a stale closedAt); null: a plain status write (e.g.
 * human ↔ pending_customer, spam).
 */
export function statusTransition(
  row: { status: string; closedAt?: Date | null },
  next: string | undefined,
): "close" | "open" | null {
  if (next === undefined || next === row.status) return null;
  if (CLOSED.includes(next)) return "close";
  if (OPEN.includes(next) && (CLOSED.includes(row.status) || !!row.closedAt)) return "open";
  return null;
}
