import { isCollaboratorScope, scopeAssigneeId, visibleConversationWhere } from "./visibility";
import { conversationScopeSql, inConversationScope } from "../insights/insights-scope";

describe("collaborator visibility (respond.io parity)", () => {
  const mine = visibleConversationWhere({ conversationVisibility: "assigned" }, "u1");

  it("assigned-only members see their own and the ones they collaborate on", () => {
    expect(mine).toEqual({ OR: [{ assigneeId: "u1" }, { collaborators: { some: { userId: "u1" } } }] });
    expect(visibleConversationWhere({ conversationVisibility: "all" }, "u1")).toEqual({});
  });

  it("scopeAssigneeId reads both shapes and nothing else", () => {
    expect(scopeAssigneeId(mine)).toBe("u1");
    expect(scopeAssigneeId({ assigneeId: "u1" })).toBe("u1");
    expect(scopeAssigneeId({})).toBeNull();
    expect(scopeAssigneeId({ id: { in: [] } })).toBeNull();
    expect(scopeAssigneeId({ OR: [{ assigneeId: "u1" }, { collaborators: { some: { userId: "u2" } } }] })).toBeNull();
    expect(scopeAssigneeId({ OR: [{ assigneeId: "u1" }], workspaceId: "w" } as never)).toBeNull();
    expect(isCollaboratorScope(mine)).toBe(true);
    expect(isCollaboratorScope({ assigneeId: "u1" })).toBe(false);
  });

  it("raw SQL scope includes collaborations for the parity shape, unchanged for the legacy one", () => {
    const sql = conversationScopeSql(mine, "c");
    expect(sql.strings.join("?")).toBe(
      'AND (c."assigneeId" = ? OR EXISTS (SELECT 1 FROM "ConversationCollaborator" cc WHERE cc."conversationId" = c."id" AND cc."userId" = ?))',
    );
    expect(sql.values).toEqual(["u1", "u1"]);
    expect(conversationScopeSql({ assigneeId: "u1" }, "c").strings.join("?")).toBe('AND c."assigneeId" = ?');
    expect(conversationScopeSql({ id: { in: [] } }, "c").strings.join("?")).toBe("AND FALSE");
  });

  it("the oracle twin agrees", () => {
    expect(inConversationScope(mine, "u1")).toBe(true);
    expect(inConversationScope(mine, "u2", ["u1"])).toBe(true);
    expect(inConversationScope(mine, "u2", ["u3"])).toBe(false);
    expect(inConversationScope({ id: { in: [] } }, "u1")).toBe(false);
  });
});
