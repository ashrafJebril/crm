/**
 * respond.io parity (parity:routing): shared conversation-state vocabulary.
 *
 * Conversation.status keeps its existing values: "human" (open, the legacy
 * name), "pending_customer" (open, waiting on the customer), "resolved" and
 * "closed" (closed), "spam" (sticky). respond.io has only Open/Closed, so the
 * parity layer reads the first two as open and the next two as closed.
 */
export const OPEN_STATUSES = ["human", "pending_customer"] as const;
export const CLOSED_STATUSES = ["resolved", "closed"] as const;

export const CLOSING_NOTE_MODES = ["off", "optional", "category_required", "all_required"] as const;
export type ClosingNoteMode = (typeof CLOSING_NOTE_MODES)[number];

/** Auto-close window bounds: 30 minutes .. 14 days. */
export const AUTO_CLOSE_MIN_MINUTES = 30;
export const AUTO_CLOSE_MAX_MINUTES = 20160;

export const CATEGORY_OUTCOMES = ["won", "lost", "neutral"] as const;
export const TEAM_ASSIGNMENT_MODES = ["manual", "round_robin", "least_open"] as const;

export function isOpenStatus(status: string | null | undefined): boolean {
  return (OPEN_STATUSES as readonly string[]).includes(status ?? "");
}
export function isClosedStatus(status: string | null | undefined): boolean {
  return (CLOSED_STATUSES as readonly string[]).includes(status ?? "");
}
