import { Prisma } from "@prisma/client";
import { isCollaboratorScope, scopeAssigneeId } from "../permissions/visibility";

/** A viewer's conversation scope, as `PermissionService.conversationScope`
 *  returns it: `{}` (everything), assigned-only (`{ OR: [{ assigneeId },
 *  { collaborators }] }` since respond.io parity, or the legacy `{ assigneeId }`)
 *  or a closed scope (`{ id: { in: [] } }`, a non-member). */
export type ConversationScope = Prisma.ConversationWhereInput;

/**
 * The conversation scope as a raw-SQL fragment on alias `alias`
 * (`AND <alias>."assigneeId" = $1`): assigned-only members see their own (and,
 * for the parity shape, the conversations they collaborate on); anything other
 * than "everything" or "assigned to X" matches nothing (fails closed). Moved
 * from `dashboard.module.ts` `sqlScope` (SP-11). Every conversation- or
 * message-derived insight is computed under it, inside the SQL (Review Focus 1).
 */
export function conversationScopeSql(scope: ConversationScope, alias: string): Prisma.Sql {
  if (Object.keys(scope).length === 0) return Prisma.empty;
  if (typeof scope.assigneeId === "string") {
    return Prisma.sql`AND ${Prisma.raw(alias)}."assigneeId" = ${scope.assigneeId}`;
  }
  if (isCollaboratorScope(scope)) {
    const uid = scopeAssigneeId(scope) as string;
    const a = Prisma.raw(alias);
    return Prisma.sql`AND (${a}."assigneeId" = ${uid} OR EXISTS (SELECT 1 FROM "ConversationCollaborator" cc WHERE cc."conversationId" = ${a}."id" AND cc."userId" = ${uid}))`;
  }
  return Prisma.sql`AND FALSE`;
}

/** Test/oracle twin of `conversationScopeSql`: may a conversation with this
 *  assignee (and these collaborators) be counted for the scope? */
export function inConversationScope(scope: ConversationScope, assigneeId: string | null, collaboratorIds: readonly string[] = []): boolean {
  if (Object.keys(scope).length === 0) return true;
  if (typeof scope.assigneeId === "string") return assigneeId === scope.assigneeId;
  const uid = isCollaboratorScope(scope) ? scopeAssigneeId(scope) : null;
  if (uid) return assigneeId === uid || collaboratorIds.includes(uid);
  return false;
}
