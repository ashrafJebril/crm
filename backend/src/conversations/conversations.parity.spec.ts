import { BadRequestException } from "@nestjs/common";
import { ConversationsService } from "./conversations.service";

/** respond.io parity: PATCH status → state machine; list filters + new fields; staff/inbound hooks. */
describe("ConversationsService parity", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: "cv1",
    workspaceId: "ws1",
    channel: "whatsapp",
    status: "human",
    closedAt: null,
    escalated: false,
    escalateReason: null,
    assigneeId: null,
    version: 3,
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    labels: [{ labelId: "l1" }],
    ...over,
  });

  function build(state: Record<string, jest.Mock> | undefined, current = row()) {
    const prisma = {
      conversation: {
        findFirst: jest.fn().mockResolvedValue(current),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
      },
      workspaceMember: { findFirst: jest.fn().mockResolvedValue({ userId: "u1" }) },
      channel: { findMany: jest.fn().mockResolvedValue([]) },
      integration: { findMany: jest.fn().mockResolvedValue([]) },
      message: { groupBy: jest.fn().mockResolvedValue([]), create: jest.fn().mockResolvedValue({ id: "m1" }) },
    };
    const realtime = { emitToWorkspace: jest.fn() };
    const lOutbound = { queueReply: jest.fn() };
    const svc = new ConversationsService(
      prisma as never,
      realtime as never,
      lOutbound as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      state as never,
    );
    return { prisma, svc };
  }
  const stateMock = () => ({
    checkClose: jest.fn().mockResolvedValue(null),
    close: jest.fn().mockResolvedValue(undefined),
    open: jest.fn().mockResolvedValue(undefined),
    onStaffOutbound: jest.fn(),
    onInbound: jest.fn().mockResolvedValue({ blocked: false }),
  });

  it("PATCH status closed goes through the state machine (checked before the write)", async () => {
    const state = stateMock();
    const { prisma, svc } = build(state);
    await svc.update("ws1", "cv1", { status: "closed", version: 3, closingCategoryId: "cat1", closingSummary: "done" }, "u1");
    expect(state.checkClose).toHaveBeenCalledWith("ws1", { source: "user", actorId: "u1", categoryId: "cat1", summary: "done" });
    const data = prisma.conversation.updateMany.mock.calls[0][0].data;
    expect(data.status).toBeUndefined();
    expect(data.statusChangedAt).toBeUndefined();
    expect(data.version).toEqual({ increment: 1 });
    expect(state.close).toHaveBeenCalledWith("ws1", "cv1", {
      source: "user",
      actorId: "u1",
      categoryId: "cat1",
      summary: "done",
      asStatus: "closed",
    });
  });

  it("PATCH status resolved closes into resolved", async () => {
    const state = stateMock();
    const { svc } = build(state);
    await svc.update("ws1", "cv1", { status: "resolved" }, "u1");
    expect(state.close.mock.calls[0][2].asStatus).toBe("resolved");
  });

  it("a closing-note 400 leaves the conversation untouched", async () => {
    const state = stateMock();
    state.checkClose.mockRejectedValue(new BadRequestException("A closing category is required"));
    const { prisma, svc } = build(state);
    await expect(svc.update("ws1", "cv1", { status: "closed" }, "u1")).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.conversation.updateMany).not.toHaveBeenCalled();
    expect(state.close).not.toHaveBeenCalled();
  });

  it("PATCH status human on a closed conversation reopens through the state machine", async () => {
    const state = stateMock();
    const { svc } = build(state, row({ status: "closed", closedAt: new Date() }));
    await svc.update("ws1", "cv1", { status: "human" }, "u1");
    expect(state.open).toHaveBeenCalledWith("ws1", "cv1", { source: "user", actorId: "u1" });
  });

  it("PATCH pending_customer from closed reopens then sets the status", async () => {
    const state = stateMock();
    const { prisma, svc } = build(state, row({ status: "closed" }));
    await svc.update("ws1", "cv1", { status: "pending_customer" }, "u1");
    expect(state.open).toHaveBeenCalled();
    expect(prisma.conversation.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "pending_customer" }) }),
    );
  });

  it("a plain status write (human → pending_customer) keeps the old path", async () => {
    const state = stateMock();
    const { prisma, svc } = build(state);
    await svc.update("ws1", "cv1", { status: "pending_customer" }, "u1");
    expect(prisma.conversation.updateMany.mock.calls[0][0].data.status).toBe("pending_customer");
    expect(state.close).not.toHaveBeenCalled();
    expect(state.open).not.toHaveBeenCalled();
  });

  it("list ANDs the parity filters with the scope and returns the new fields", async () => {
    const { prisma, svc } = build(undefined);
    prisma.conversation.findMany.mockResolvedValue([
      {
        ...row(),
        channelId: null,
        adSource: null,
        closingCategory: { id: "cat1", name: "Converted" },
        collaborators: [{ userId: "u2" }],
        teamId: "t1",
        snoozedUntil: null,
        resolutionSentiment: "positive",
      },
    ]);
    const out = await svc.list("ws1", { userId: "u1" }, { teamId: "t1", collaborator: "me", snoozed: "exclude" });
    const where = prisma.conversation.findMany.mock.calls[0][0].where;
    expect(where.AND[0]).toEqual({ workspaceId: "ws1" });
    expect(where.AND.slice(1)).toEqual([
      { teamId: "t1" },
      { collaborators: { some: { userId: "u1" } } },
      { OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: expect.any(Date) } }] },
    ]);
    expect(out[0]).toMatchObject({
      teamId: "t1",
      closingCategory: { id: "cat1", name: "Converted" },
      collaboratorIds: ["u2"],
      resolutionSentiment: "positive",
      labelIds: ["l1"],
    });
    expect(out[0]).not.toHaveProperty("collaborators");
  });

  it("list without parity filters keeps the original where", async () => {
    const { prisma, svc } = build(undefined);
    await svc.list("ws1", undefined, {});
    expect(prisma.conversation.findMany.mock.calls[0][0].where).toEqual({ workspaceId: "ws1" });
  });

  it("a staff message anchors the auto-close timer; a customer message runs onInbound", async () => {
    const state = stateMock();
    const { svc } = build(state, { ...row(), messages: [] } as never);
    await svc.addMessage("ws1", "cv1", { from: "human", body: "hi" }, { userId: "u1" });
    expect(state.onStaffOutbound).toHaveBeenCalledWith("ws1", "cv1", { userId: "u1" });
    await svc.addMessage("ws1", "cv1", { from: "them", body: "hello" }, { userId: "u1" });
    expect(state.onInbound).toHaveBeenCalledWith("ws1", "cv1", { created: false, source: "api", messageId: "m1" });
  });
});
