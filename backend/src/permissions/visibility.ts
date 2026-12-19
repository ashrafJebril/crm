import type { Prisma } from "@prisma/client";
import type { ConversationVisibility } from "./system-roles";
import type { PermissionsJson } from "./catalog";

/** The single place "assigned-only" conversation visibility is turned into a
 *  Prisma filter. `null` (super-admin / impersonation, no member row) sees
 *  everything, the same as the permission bypass. */
export function visibleConversationWhere(
  eff: { conversationVisibility: ConversationVisibility | string } | null | undefined,
  userId: string,
): Prisma.ConversationWhereInput {
  // respond.io parity: a collaborator sees the conversation too. The shape is
  // pinned (`scopeAssigneeId` reads it back for the raw-SQL consumers).
  if (eff && eff.conversationVisibility === "assigned") {
    return { OR: [{ assigneeId: userId }, { collaborators: { some: { userId } } }] };
  }
  return {};
}

/**
 * The member of an "assigned-only" scope: the `{ OR: [{ assigneeId },
 * { collaborators }] }` shape `visibleConversationWhere` builds, or the legacy
 * `{ assigneeId }` shape. null for any other scope (everything, or closed).
 * Raw-SQL consumers (insights, home, search) build their filter from it.
 */
export function scopeAssigneeId(scope: Prisma.ConversationWhereInput | null | undefined): string | null {
  if (!scope) return null;
  if (typeof scope.assigneeId === "string" && Object.keys(scope).length === 1) return scope.assigneeId;
  if (isCollaboratorScope(scope)) return (scope.OR as Array<{ assigneeId: string }>)[0].assigneeId;
  return null;
}

/** True for the `{ OR: [{ assigneeId: u }, { collaborators: { some: { userId: u } } }] }` shape. */
export function isCollaboratorScope(scope: Prisma.ConversationWhereInput | null | undefined): boolean {
  if (!scope || Object.keys(scope).length !== 1 || !Array.isArray(scope.OR) || scope.OR.length !== 2) return false;
  const a = scope.OR[0] as { assigneeId?: unknown };
  const c = scope.OR[1] as { collaborators?: { some?: { userId?: unknown } } };
  return typeof a?.assigneeId === "string" && c?.collaborators?.some?.userId === a.assigneeId;
}

/** The member making a request. `bypass` is true for super-admin and
 *  impersonation sessions, which act without a member row and see everything
 *  (same as the permission guard). Internal callers (workflows, webhooks, the
 *  resolution sweep, the MCP server) pass no viewer at all and are unfiltered:
 *  they act as the workspace, not as a member. */
export interface Viewer {
  userId: string;
  bypass?: boolean;
  /** SP-27: an API-key request: the key's scopes as permissions. Every
   *  in-service permission check (`viewerCan`) is limited to them; conversation
   *  visibility stays the creator's. */
  limit?: PermissionsJson;
}
