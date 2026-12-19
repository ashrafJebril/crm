import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { ClosingCategoriesService } from "./closing-categories.service";

function build(lifecycle?: unknown) {
  const prisma = {
    workspace: {
      findUnique: jest.fn().mockResolvedValue({ autoCloseMinutes: null, closingNoteMode: "off" }),
      update: jest.fn().mockResolvedValue({}),
    },
    closingCategory: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue({ id: "cat1", position: 3, archivedAt: null }),
      create: jest.fn(async ({ data }: { data: object }) => ({ id: "new", ...data })),
      update: jest.fn(async ({ data }: { data: object }) => ({ id: "cat1", ...data })),
      count: jest.fn().mockResolvedValue(2),
    },
  };
  return { prisma, svc: new ClosingCategoriesService(prisma as never, lifecycle as never) };
}

describe("conversation settings", () => {
  it("reads the defaults", async () => {
    expect(await build().svc.getSettings("ws1")).toEqual({ autoCloseMinutes: null, closingNoteMode: "off" });
  });

  it("writes valid values", async () => {
    const { prisma, svc } = build();
    await svc.updateSettings("ws1", { autoCloseMinutes: 60, closingNoteMode: "category_required" });
    expect(prisma.workspace.update).toHaveBeenCalledWith({ where: { id: "ws1" }, data: { autoCloseMinutes: 60, closingNoteMode: "category_required" } });
    await svc.updateSettings("ws1", { autoCloseMinutes: null });
    expect(prisma.workspace.update).toHaveBeenLastCalledWith({ where: { id: "ws1" }, data: { autoCloseMinutes: null } });
  });

  it.each([[29], [20161], [45.5]])("rejects autoCloseMinutes %p", async (v) => {
    const err = await build().svc.updateSettings("ws1", { autoCloseMinutes: v }).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: "settings.auto_close_range" });
  });

  it("rejects an unknown closing mode", async () => {
    await expect(build().svc.updateSettings("ws1", { closingNoteMode: "always" })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe("closing categories", () => {
  it("lists active ones by default, all with includeArchived", async () => {
    const { prisma, svc } = build();
    await svc.list("ws1");
    expect(prisma.closingCategory.findMany.mock.calls[0][0].where).toEqual({ workspaceId: "ws1", archivedAt: null });
    await svc.list("ws1", { includeArchived: true });
    expect(prisma.closingCategory.findMany.mock.calls[1][0].where).toEqual({ workspaceId: "ws1" });
  });

  it("creates at the end with the validated lost stage", async () => {
    const lc = { listStages: jest.fn().mockResolvedValue([{ key: "churned" }]) };
    const { prisma, svc } = build(lc);
    await svc.create("ws1", { name: " Not interested ", outcome: "lost", lostStageKey: "churned", description: "price" });
    expect(prisma.closingCategory.create.mock.calls[0][0].data).toEqual({
      workspaceId: "ws1",
      name: "Not interested",
      description: "price",
      outcome: "lost",
      lostStageKey: "churned",
      position: 4,
    });
  });

  it("an unknown lost stage is 400; a duplicate name is 409", async () => {
    const lc = { listStages: jest.fn().mockResolvedValue([{ key: "lead" }]) };
    await expect(build(lc).svc.create("ws1", { name: "X", lostStageKey: "nope" })).rejects.toBeInstanceOf(BadRequestException);
    const t = build();
    t.prisma.closingCategory.create.mockRejectedValue({ code: "P2002" });
    await expect(t.svc.create("ws1", { name: "X" })).rejects.toBeInstanceOf(ConflictException);
  });

  it("archives, but keeps at least one active category", async () => {
    const { prisma, svc } = build();
    expect(await svc.archive("ws1", "cat1")).toEqual({ ok: true });
    expect(prisma.closingCategory.update).toHaveBeenCalledWith({ where: { id: "cat1" }, data: { archivedAt: expect.any(Date) } });
    prisma.closingCategory.count.mockResolvedValue(0);
    const err = await svc.archive("ws1", "cat1").catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: "closing.last_active" });
  });

  it("update restores an archived category and 404s a foreign one", async () => {
    const { prisma, svc } = build();
    await svc.update("ws1", "cat1", { archived: false, outcome: "won" });
    expect(prisma.closingCategory.update.mock.calls[0][0].data).toEqual({ outcome: "won", archivedAt: null });
    prisma.closingCategory.findFirst.mockResolvedValue(null);
    await expect(svc.update("ws1", "x", { name: "y" })).rejects.toBeInstanceOf(NotFoundException);
  });
});
