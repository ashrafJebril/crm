import { BadRequestException, NotFoundException } from "@nestjs/common";
import { CollaboratorsService } from "./collaborators.service";

function build(opts: { conv?: unknown; member?: unknown } = {}) {
  const prisma = {
    conversation: {
      findFirst: jest.fn().mockResolvedValue(opts.conv === undefined ? { id: "c1", contactId: "k1", channel: "whatsapp", assigneeId: "owner" } : opts.conv),
    },
    workspaceMember: { findFirst: jest.fn().mockResolvedValue(opts.member === undefined ? { user: { name: "Noor" } } : opts.member) },
    conversationCollaborator: {
      findMany: jest.fn().mockResolvedValue([
        { userId: "u2", addedById: "me", createdAt: new Date(0), user: { id: "u2", name: "Noor", initials: "N", color: "1", status: "away" } },
      ]),
      create: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ name: "Noor" }) },
  };
  const timeline = { record: jest.fn() };
  const realtime = { emitToWorkspace: jest.fn() };
  return { prisma, timeline, realtime, svc: new CollaboratorsService(prisma as never, timeline as never, realtime as never) };
}
const ME = { type: "user" as const, id: "me" };

describe("CollaboratorsService", () => {
  it("lists collaborators with user summaries", async () => {
    const out = await build().svc.list("ws1", "c1");
    expect(out).toEqual([{ userId: "u2", name: "Noor", initials: "N", color: "1", status: "away", addedById: "me", createdAt: new Date(0) }]);
  });

  it("adds a member and records collaborator_added", async () => {
    const t = build();
    expect(await t.svc.add("ws1", "c1", "u2", ME)).toEqual({ added: true });
    expect(t.prisma.conversationCollaborator.create).toHaveBeenCalledWith({ data: { conversationId: "c1", userId: "u2", addedById: "me" } });
    expect(t.timeline.record).toHaveBeenCalledWith(expect.objectContaining({ type: "collaborator_added", data: { userId: "u2", userName: "Noor" } }));
  });

  it("is idempotent on an existing collaborator", async () => {
    const t = build();
    t.prisma.conversationCollaborator.create.mockRejectedValue({ code: "P2002" });
    expect(await t.svc.add("ws1", "c1", "u2", ME)).toEqual({ added: false });
    expect(t.timeline.record).not.toHaveBeenCalled();
  });

  it("rejects a non-member; 404s a foreign conversation", async () => {
    await expect(build({ member: null }).svc.add("ws1", "c1", "x", ME)).rejects.toBeInstanceOf(BadRequestException);
    await expect(build({ conv: null }).svc.add("ws1", "c9", "u2", ME)).rejects.toBeInstanceOf(NotFoundException);
  });

  it("removes and records collaborator_removed only when one was removed", async () => {
    const t = build();
    expect(await t.svc.remove("ws1", "c1", "u2", ME)).toEqual({ removed: true });
    expect(t.prisma.conversationCollaborator.deleteMany).toHaveBeenCalledWith({ where: { conversationId: "c1", userId: "u2" } });
    expect(t.timeline.record.mock.calls[0][0].type).toBe("collaborator_removed");
    t.prisma.conversationCollaborator.deleteMany.mockResolvedValue({ count: 0 });
    expect(await t.svc.remove("ws1", "c1", "u2", ME)).toEqual({ removed: false });
    expect(t.timeline.record).toHaveBeenCalledTimes(1);
  });

  it("addMentioned skips the assignee, ignores opaque thread ids and never throws", async () => {
    const t = build();
    expect(await t.svc.addMentioned("ws1", "c1", ["owner", "u2", "u2"], "me")).toEqual(["u2"]);
    expect(t.prisma.conversationCollaborator.create).toHaveBeenCalledTimes(1);
    const opaque = build({ conv: null });
    expect(await opaque.svc.addMentioned("ws1", "fb_thread_1", ["u2"], "me")).toEqual([]);
    const bad = build({ member: null });
    expect(await bad.svc.addMentioned("ws1", "c1", ["x"], "me")).toEqual([]);
    const down = build();
    down.prisma.conversation.findFirst.mockRejectedValue(new Error("down"));
    expect(await down.svc.addMentioned("ws1", "c1", ["u2"], null)).toEqual([]);
  });
});
