import { BadRequestException, NotFoundException } from "@nestjs/common";
import { AssignmentService, pickAssignee, type Candidate } from "./assignment.service";

const c = (userId: string, status = "online", open = 0): Candidate => ({ userId, status, open });

describe("pickAssignee", () => {
  const team = [c("a"), c("b"), c("c")];

  it("round robin starts after the pointer and wraps", () => {
    expect(pickAssignee(team, { mode: "round_robin", pointer: null })).toBe("a");
    expect(pickAssignee(team, { mode: "round_robin", pointer: "a" })).toBe("b");
    expect(pickAssignee(team, { mode: "round_robin", pointer: "c" })).toBe("a");
    // a pointer that left the team starts from the top
    expect(pickAssignee(team, { mode: "round_robin", pointer: "gone" })).toBe("a");
  });

  it("round robin skips offline members when onlineOnly", () => {
    const t = [c("a"), c("b", "away"), c("c", "offline"), c("d")];
    expect(pickAssignee(t, { mode: "round_robin", pointer: "a", onlineOnly: true })).toBe("d");
    expect(pickAssignee(t, { mode: "round_robin", pointer: "a", onlineOnly: false })).toBe("b");
  });

  it("maxOpen excludes members at the cap", () => {
    const t = [c("a", "online", 3), c("b", "online", 1)];
    expect(pickAssignee(t, { mode: "round_robin", pointer: "b", maxOpen: 3 })).toBe("b");
    expect(pickAssignee(t, { mode: "round_robin", pointer: "b", maxOpen: 1 })).toBeNull();
  });

  it("least open takes the fewest open, ties in round-robin order after the pointer", () => {
    const t = [c("a", "online", 2), c("b", "online", 1), c("c", "online", 1)];
    expect(pickAssignee(t, { mode: "least_open", pointer: null })).toBe("b");
    expect(pickAssignee(t, { mode: "least_open", pointer: "b" })).toBe("c");
  });

  it("nobody qualifies → null", () => {
    expect(pickAssignee([], { mode: "round_robin" })).toBeNull();
    expect(pickAssignee([c("a", "away")], { mode: "least_open", onlineOnly: true })).toBeNull();
  });
});

const T0 = new Date("2026-12-19T10:00:00Z");
const conv = (over: Record<string, unknown> = {}) => ({
  id: "c1",
  contactId: "k1",
  channel: "whatsapp",
  assigneeId: null,
  teamId: null,
  aiEnabled: false,
  aiPausedAt: null,
  version: 4,
  updatedAt: T0,
  labels: [],
  ...over,
});

function build(opts: { row?: Record<string, unknown> | null; team?: Record<string, unknown> | null; users?: unknown[]; open?: unknown[]; members?: unknown[]; lastEvent?: unknown } = {}) {
  const row = opts.row === undefined ? conv() : opts.row;
  const prisma = {
    conversation: {
      findFirst: jest.fn().mockResolvedValue(row),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      groupBy: jest.fn().mockResolvedValue(opts.open ?? []),
    },
    workspaceMember: {
      findFirst: jest.fn().mockResolvedValue({ userId: "u1" }),
      findMany: jest.fn().mockResolvedValue(opts.members ?? []),
    },
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ name: `name-${where.id}` })),
      findMany: jest.fn().mockResolvedValue(opts.users ?? []),
    },
    team: {
      findFirst: jest.fn().mockResolvedValue(opts.team ?? null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    conversationEvent: { findFirst: jest.fn().mockResolvedValue(opts.lastEvent ?? null) },
    contact: { findFirst: jest.fn().mockResolvedValue({ name: "Sara" }) },
  };
  const realtime = { emitToWorkspace: jest.fn() };
  const timeline = { record: jest.fn().mockResolvedValue({ id: "e" }) };
  const notifications = { notify: jest.fn() };
  const events = { emit: jest.fn() };
  const svc = new AssignmentService(prisma as never, realtime as never, timeline as never, notifications as never, events as never);
  const write = () => prisma.conversation.updateMany.mock.calls[0]?.[0];
  const recorded = () => timeline.record.mock.calls.map((x) => ({ type: x[0].type, data: x[0].data }));
  return { prisma, realtime, timeline, notifications, events, svc, write, recorded };
}

const ME = { type: "user" as const, id: "me" };

describe("AssignmentService.assign", () => {
  it("user: member check, ownership write (version bump, notification), assigned event", async () => {
    const t = build();
    const res = await t.svc.assign("ws1", "c1", { type: "user", userId: "u1" }, ME);
    expect(res).toEqual({ assigned: true, userId: "u1", teamId: null });
    expect(t.write().data).toMatchObject({ assigneeId: "u1", version: { increment: 1 }, updatedAt: T0 });
    expect(t.notifications.notify).toHaveBeenCalledWith("ws1", ["u1"], expect.objectContaining({ type: "assignment" }));
    expect(t.events.emit).toHaveBeenCalledWith("webhook.event", expect.objectContaining({ type: "conversation.assigned" }));
    expect(t.recorded()).toEqual([{ type: "assigned", data: { userId: "u1", userName: "name-u1", teamId: null, teamName: null, mode: "manual" } }]);
  });

  it("user: a non-member is 400 with nothing written", async () => {
    const t = build();
    t.prisma.workspaceMember.findFirst.mockResolvedValue(null);
    await expect(t.svc.assign("ws1", "c1", { type: "user", userId: "x" }, ME)).rejects.toBeInstanceOf(BadRequestException);
    expect(t.prisma.conversation.updateMany).not.toHaveBeenCalled();
  });

  it("user: taking an AI-handled thread pauses the AI", async () => {
    const t = build({ row: conv({ aiEnabled: true }) });
    await t.svc.assign("ws1", "c1", { type: "user", userId: "u1" }, ME);
    expect(t.write().data.aiPausedAt).toBeInstanceOf(Date);
  });

  it("ai: agent on, unpaused, no human assignee", async () => {
    const t = build({ row: conv({ assigneeId: "u1", aiPausedAt: T0 }) });
    const res = await t.svc.assign("ws1", "c1", { type: "ai" }, ME);
    expect(res).toEqual({ assigned: true, userId: null, teamId: null });
    expect(t.write().data).toMatchObject({ assigneeId: null, aiEnabled: true, aiPausedAt: null });
    expect(t.recorded()[0]).toMatchObject({ type: "assigned", data: { ai: true, previousUserId: "u1", mode: "ai" } });
  });

  it("unassign records unassigned with the previous user", async () => {
    const t = build({ row: conv({ assigneeId: "u1" }) });
    await t.svc.assign("ws1", "c1", { type: "unassign" }, ME);
    expect(t.write().data.assigneeId).toBeNull();
    expect(t.recorded()).toEqual([{ type: "unassigned", data: { userId: "u1", userName: "name-u1", teamId: null, mode: "manual" } }]);
  });

  it("404 for an unknown conversation; 400 for an unknown target", async () => {
    await expect(build({ row: null }).svc.assign("ws1", "x", { type: "ai" }, ME)).rejects.toBeInstanceOf(NotFoundException);
    await expect(build().svc.assign("ws1", "c1", { type: "bogus" } as never, ME)).rejects.toBeInstanceOf(BadRequestException);
  });

  describe("team", () => {
    const team = (over: Record<string, unknown> = {}) => ({
      id: "t1",
      name: "Sales",
      assignmentMode: "round_robin",
      onlineOnly: false,
      maxOpen: null,
      lastAssignedUserId: "a",
      members: [{ userId: "a" }, { userId: "b" }, { userId: "c" }],
      ...over,
    });
    const users = [
      { id: "a", status: "online" },
      { id: "b", status: "online" },
      { id: "c", status: "away" },
    ];

    it("round robin: next after the pointer, pointer CAS, teamId set, events", async () => {
      const t = build({ team: team(), users });
      const res = await t.svc.assign("ws1", "c1", { type: "team", teamId: "t1" }, ME);
      expect(res).toEqual({ assigned: true, userId: "b", teamId: "t1" });
      expect(t.prisma.team.updateMany).toHaveBeenCalledWith({
        where: { id: "t1", workspaceId: "ws1", lastAssignedUserId: "a" },
        data: { lastAssignedUserId: "b" },
      });
      expect(t.write().data).toMatchObject({ assigneeId: "b", teamId: "t1" });
      expect(t.recorded().map((r) => r.type)).toEqual(["team_assigned", "assigned"]);
      expect(t.recorded()[1].data).toMatchObject({ userId: "b", teamId: "t1", teamName: "Sales", mode: "round_robin" });
    });

    it("round robin retries when another assignment moved the pointer first", async () => {
      const t = build({ team: team(), users });
      t.prisma.team.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
      t.prisma.team.findFirst.mockResolvedValueOnce(team()).mockResolvedValueOnce(team({ lastAssignedUserId: "b" }));
      const res = await t.svc.assign("ws1", "c1", { type: "team", teamId: "t1" }, ME);
      expect(res.userId).toBe("c");
      expect(t.prisma.team.updateMany).toHaveBeenLastCalledWith({
        where: { id: "t1", workspaceId: "ws1", lastAssignedUserId: "b" },
        data: { lastAssignedUserId: "c" },
      });
    });

    it("onlineOnly (team setting) skips away members", async () => {
      const t = build({ team: team({ lastAssignedUserId: "b", onlineOnly: true }), users });
      const res = await t.svc.assign("ws1", "c1", { type: "team", teamId: "t1" }, ME);
      expect(res.userId).toBe("a");
    });

    it("least open with maxOpen", async () => {
      const t = build({
        team: team({ assignmentMode: "least_open", maxOpen: 2 }),
        users,
        open: [
          { assigneeId: "a", _count: { _all: 2 } },
          { assigneeId: "b", _count: { _all: 1 } },
          { assigneeId: "c", _count: { _all: 0 } },
        ],
      });
      const res = await t.svc.assign("ws1", "c1", { type: "team", teamId: "t1" }, ME);
      expect(res.userId).toBe("c");
      expect(t.prisma.conversation.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({ where: { workspaceId: "ws1", assigneeId: { in: ["a", "b", "c"] }, status: { in: ["human", "pending_customer"] } } }),
      );
    });

    it("nobody qualifies: the conversation waits in the team queue, assigned false", async () => {
      const t = build({ team: team({ maxOpen: 1 }), users, open: ["a", "b", "c"].map((id) => ({ assigneeId: id, _count: { _all: 1 } })), row: conv({ assigneeId: "x" }) });
      const res = await t.svc.assign("ws1", "c1", { type: "team", teamId: "t1" }, ME);
      expect(res).toEqual({ assigned: false, userId: null, teamId: "t1" });
      expect(t.write().data).toMatchObject({ assigneeId: null, teamId: "t1" });
      expect(t.prisma.team.updateMany).not.toHaveBeenCalled();
      expect(t.recorded().map((r) => r.type)).toEqual(["team_assigned", "unassigned"]);
    });

    it("manual: team queue; a member who owns it keeps it", async () => {
      const t = build({ team: team({ assignmentMode: "manual" }), row: conv({ assigneeId: "b" }) });
      const res = await t.svc.assign("ws1", "c1", { type: "team", teamId: "t1" }, ME);
      expect(res).toEqual({ assigned: true, userId: "b", teamId: "t1" });
      const out = build({ team: team({ assignmentMode: "manual" }), row: conv({ assigneeId: "zz" }) });
      expect((await out.svc.assign("ws1", "c1", { type: "team", teamId: "t1" }, ME)).userId).toBeNull();
    });

    it("target mode overrides the team's", async () => {
      const t = build({ team: team({ assignmentMode: "manual" }), users });
      const res = await t.svc.assign("ws1", "c1", { type: "team", teamId: "t1", mode: "round_robin" }, ME);
      expect(res.userId).toBe("b");
    });

    it("unknown team is 404", async () => {
      await expect(build().svc.assign("ws1", "c1", { type: "team", teamId: "nope" }, ME)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("workspace", () => {
    const members = [
      { userId: "a", role: "agent" },
      { userId: "v", role: "Viewer" },
      { userId: "b", role: "owner" },
    ];
    const users = [
      { id: "a", status: "online" },
      { id: "v", status: "online" },
      { id: "b", status: "online" },
    ];

    it("round robin over non-viewer members after the last workspace assignment", async () => {
      const t = build({ members, users, lastEvent: { data: { userId: "a", scope: "workspace" } } });
      const res = await t.svc.assign("ws1", "c1", { type: "workspace" }, ME);
      expect(res.userId).toBe("b");
      expect(t.prisma.conversationEvent.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { workspaceId: "ws1", type: "assigned", data: { path: ["scope"], equals: "workspace" } } }),
      );
      expect(t.recorded()[0].data).toMatchObject({ userId: "b", scope: "workspace", mode: "round_robin" });
    });

    it("nobody online → assigned false, nothing written", async () => {
      const t = build({ members, users: users.map((u) => ({ ...u, status: "offline" })) });
      const res = await t.svc.assign("ws1", "c1", { type: "workspace", onlineOnly: true }, ME);
      expect(res).toEqual({ assigned: false, userId: null, teamId: null });
      expect(t.prisma.conversation.updateMany).not.toHaveBeenCalled();
    });
  });
});

describe("takeover / handback", () => {
  it("takeover assigns to me, pauses the AI and records takeover", async () => {
    const t = build({ row: conv({ aiEnabled: true, assigneeId: null }) });
    const res = await t.svc.takeover("ws1", "c1", "me");
    expect(res).toEqual({ assigned: true, userId: "me", teamId: null });
    expect(t.write().data).toMatchObject({ assigneeId: "me" });
    expect(t.write().data.aiPausedAt).toBeInstanceOf(Date);
    expect(t.recorded()[0]).toMatchObject({ type: "takeover", data: { userId: "me" } });
    // assigning to yourself sends no notification
    expect(t.notifications.notify).not.toHaveBeenCalled();
  });

  it("handback hands the thread to the AI and records ai_handback", async () => {
    const t = build({ row: conv({ aiEnabled: true, aiPausedAt: T0, assigneeId: "me" }) });
    await t.svc.handback("ws1", "c1", ME);
    expect(t.write().data).toMatchObject({ assigneeId: null, aiEnabled: true, aiPausedAt: null });
    expect(t.recorded()[0].type).toBe("ai_handback");
  });
});
