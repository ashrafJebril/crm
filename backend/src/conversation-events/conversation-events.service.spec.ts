import { NotFoundException } from "@nestjs/common";
import { ConversationEventsService, CONVERSATION_EVENT_REALTIME } from "./conversation-events.service";

const row = (over: Record<string, unknown> = {}) => ({
  id: "ev1",
  workspaceId: "ws1",
  conversationId: "c1",
  contactId: "k1",
  type: "assigned",
  actorType: "workflow",
  actorId: "wf1",
  data: { to: "u1" },
  createdAt: new Date("2026-12-19T10:00:00Z"),
  ...over,
});

describe("ConversationEventsService", () => {
  it("writes the event and pushes it to the workspace room", async () => {
    const create = jest.fn(async () => row());
    const emit = jest.fn();
    const svc = new ConversationEventsService(
      { conversationEvent: { create } } as never,
      { emitToWorkspace: emit } as never,
    );
    const res = await svc.record({
      workspaceId: "ws1",
      conversationId: "c1",
      contactId: "k1",
      type: "assigned",
      actor: { type: "workflow", id: "wf1" },
      data: { to: "u1" },
    });
    expect(res).toEqual({ id: "ev1" });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: "assigned", actorType: "workflow", actorId: "wf1", data: { to: "u1" } }),
    });
    expect(emit).toHaveBeenCalledWith("ws1", CONVERSATION_EVENT_REALTIME, {
      conversationId: "c1",
      event: expect.objectContaining({ id: "ev1", type: "assigned", actor: { type: "workflow", id: "wf1" }, at: "2026-12-19T10:00:00.000Z" }),
    });
  });

  it("never throws when the write fails", async () => {
    const svc = new ConversationEventsService({
      conversationEvent: { create: jest.fn(async () => { throw new Error("db down"); }) },
    } as never);
    await expect(
      svc.record({ workspaceId: "ws1", conversationId: "c1", type: "opened", actor: { type: "contact" } }),
    ).resolves.toBeNull();
  });

  it("lists oldest first after the visibility check", async () => {
    const findMany = jest.fn(async () => [row(), row({ id: "ev2", type: "closed" })]);
    const assert = jest.fn(async () => undefined);
    const svc = new ConversationEventsService(
      { conversationEvent: { findMany } } as never,
      undefined,
      { assertConversationVisible: assert } as never,
    );
    const out = await svc.list("ws1", "c1", { userId: "u1" } as never, { limit: 5000 });
    expect(assert).toHaveBeenCalledWith("ws1", "c1", { userId: "u1" });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { createdAt: "asc" }, take: 1000 }));
    expect(out.map((e: { id: string }) => e.id)).toEqual(["ev1", "ev2"]);
  });

  it("propagates a hidden conversation as 404", async () => {
    const svc = new ConversationEventsService(
      { conversationEvent: { findMany: jest.fn() } } as never,
      undefined,
      { assertConversationVisible: jest.fn(async () => { throw new NotFoundException(); }) } as never,
    );
    await expect(svc.list("ws1", "c1", { userId: "u1" } as never)).rejects.toBeInstanceOf(NotFoundException);
  });
});
