import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { TeamsService } from "./teams.service";

const teamRow = (over: Record<string, unknown> = {}) => ({
  id: "t1",
  workspaceId: "ws1",
  name: "Sales",
  description: null,
  assignmentMode: "round_robin",
  onlineOnly: true,
  maxOpen: 5,
  lastAssignedUserId: null,
  createdAt: new Date("2026-12-19T00:00:00Z"),
  members: [
    { userId: "u1", user: { id: "u1", name: "Roaa", initials: "R", color: "150", status: "online", lastSeenAt: null } },
  ],
  ...over,
});

function build() {
  const prisma = {
    team: {
      findMany: jest.fn().mockResolvedValue([teamRow()]),
      findFirst: jest.fn().mockResolvedValue(teamRow()),
      create: jest.fn().mockResolvedValue({ id: "t1" }),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
    teamMember: {
      createMany: jest.fn().mockReturnValue("createMany"),
      deleteMany: jest.fn().mockReturnValue("deleteMany"),
    },
    workspaceMember: { findMany: jest.fn().mockResolvedValue([{ userId: "u1" }, { userId: "u2" }]) },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  return { prisma, svc: new TeamsService(prisma as never) };
}

describe("TeamsService", () => {
  it("lists teams with member summaries", async () => {
    const { svc } = build();
    const [t] = await svc.list("ws1");
    expect(t).toMatchObject({ id: "t1", name: "Sales", assignmentMode: "round_robin", onlineOnly: true, maxOpen: 5, memberIds: ["u1"] });
    expect(t.members[0]).toEqual({ userId: "u1", name: "Roaa", initials: "R", color: "150", status: "online", lastSeenAt: null });
  });

  it("creates with members after checking they belong to the workspace", async () => {
    const { prisma, svc } = build();
    await svc.create("ws1", { name: " Sales ", assignmentMode: "least_open", userIds: ["u1", "u2", "u1"] });
    expect(prisma.team.create).toHaveBeenCalledWith({
      data: { workspaceId: "ws1", name: "Sales", description: null, assignmentMode: "least_open", onlineOnly: false, maxOpen: null },
    });
    expect(prisma.teamMember.createMany).toHaveBeenCalledWith({
      data: [{ teamId: "t1", userId: "u1" }, { teamId: "t1", userId: "u2" }],
      skipDuplicates: true,
    });
  });

  it("rejects a member from another workspace with the missing ids", async () => {
    const { svc } = build();
    const err = await svc.create("ws1", { name: "X", userIds: ["u1", "evil"] }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({ code: "teams.not_members", userIds: ["evil"] });
  });

  it.each([
    [{ name: "" }, "teams.name_required"],
    [{ name: "x", assignmentMode: "random" }, "teams.mode"],
    [{ name: "x", maxOpen: 0 }, "teams.max_open"],
  ])("validates %j", async (dto, code) => {
    const err = await build().svc.create("ws1", dto).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code });
  });

  it("a duplicate name is 409", async () => {
    const { prisma, svc } = build();
    prisma.team.create.mockRejectedValue({ code: "P2002" });
    await expect(svc.create("ws1", { name: "Sales" })).rejects.toBeInstanceOf(ConflictException);
  });

  it("updates only given fields; 404 for a foreign team", async () => {
    const { prisma, svc } = build();
    await svc.update("ws1", "t1", { onlineOnly: false, maxOpen: null });
    expect(prisma.team.update).toHaveBeenCalledWith({ where: { id: "t1" }, data: { onlineOnly: false, maxOpen: null } });
    prisma.team.findFirst.mockResolvedValue(null);
    await expect(svc.update("ws1", "t9", { name: "x" })).rejects.toBeInstanceOf(NotFoundException);
  });

  it("replaces members in one transaction", async () => {
    const { prisma, svc } = build();
    await svc.setMembers("ws1", "t1", ["u2"]);
    expect(prisma.teamMember.deleteMany).toHaveBeenCalledWith({ where: { teamId: "t1", userId: { notIn: ["u2"] } } });
    expect(prisma.teamMember.createMany).toHaveBeenCalledWith({ data: [{ teamId: "t1", userId: "u2" }], skipDuplicates: true });
    expect(prisma.$transaction).toHaveBeenCalledWith(["deleteMany", "createMany"]);
  });

  it("setMembers validates the payload shape", async () => {
    await expect(build().svc.setMembers("ws1", "t1", "u1")).rejects.toBeInstanceOf(BadRequestException);
  });

  it("deletes a team of the workspace", async () => {
    const { prisma, svc } = build();
    expect(await svc.remove("ws1", "t1")).toEqual({ ok: true });
    expect(prisma.team.delete).toHaveBeenCalledWith({ where: { id: "t1" } });
  });
});
