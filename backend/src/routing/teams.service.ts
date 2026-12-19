import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { TEAM_ASSIGNMENT_MODES } from "./routing-constants";

export interface TeamInput {
  name?: string;
  description?: string | null;
  assignmentMode?: string;
  onlineOnly?: boolean;
  maxOpen?: number | null;
  /** POST only: initial members. */
  userIds?: string[];
}

const TEAM_INCLUDE = {
  members: {
    orderBy: [{ createdAt: "asc" }, { userId: "asc" }],
    include: { user: { select: { id: true, name: true, initials: true, color: true, status: true, lastSeenAt: true } } },
  },
} satisfies Prisma.TeamInclude;

type TeamRow = Prisma.TeamGetPayload<{ include: typeof TEAM_INCLUDE }>;

export function shapeTeam(t: TeamRow) {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    assignmentMode: t.assignmentMode,
    onlineOnly: t.onlineOnly,
    maxOpen: t.maxOpen,
    lastAssignedUserId: t.lastAssignedUserId,
    memberIds: t.members.map((m) => m.userId),
    members: t.members.map((m) => ({
      userId: m.userId,
      name: m.user.name,
      initials: m.user.initials,
      color: m.user.color,
      status: m.user.status,
      lastSeenAt: m.user.lastSeenAt,
    })),
    createdAt: t.createdAt,
  };
}

function isP2002(e: unknown): boolean {
  return (e as { code?: string })?.code === "P2002";
}

/** respond.io parity: teams (assignment pools). */
@Injectable()
export class TeamsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(workspaceId: string) {
    const rows = await this.prisma.team.findMany({
      where: { workspaceId },
      orderBy: { name: "asc" },
      include: TEAM_INCLUDE,
    });
    return rows.map(shapeTeam);
  }

  private validate(dto: TeamInput, creating: boolean) {
    if (creating || dto.name !== undefined) {
      if (!dto.name?.trim()) throw new BadRequestException({ message: "name is required", code: "teams.name_required" });
    }
    if (dto.assignmentMode !== undefined && !(TEAM_ASSIGNMENT_MODES as readonly string[]).includes(dto.assignmentMode)) {
      throw new BadRequestException({
        message: `assignmentMode must be one of ${TEAM_ASSIGNMENT_MODES.join(", ")}`,
        code: "teams.mode",
      });
    }
    if (dto.maxOpen !== undefined && dto.maxOpen !== null && (!Number.isInteger(dto.maxOpen) || dto.maxOpen < 1 || dto.maxOpen > 10000)) {
      throw new BadRequestException({ message: "maxOpen must be null or an integer between 1 and 10000", code: "teams.max_open" });
    }
  }

  /** Every id must be a member of the workspace (400 otherwise). Deduped. */
  async assertMembers(workspaceId: string, userIds: unknown): Promise<string[]> {
    if (!Array.isArray(userIds) || userIds.some((u) => typeof u !== "string" || !u)) {
      throw new BadRequestException({ message: "userIds must be an array of user ids", code: "teams.user_ids" });
    }
    const ids = [...new Set(userIds as string[])];
    if (ids.length === 0) return [];
    const found = await this.prisma.workspaceMember.findMany({
      where: { workspaceId, userId: { in: ids } },
      select: { userId: true },
    });
    const ok = new Set(found.map((m) => m.userId));
    const missing = ids.filter((id) => !ok.has(id));
    if (missing.length) {
      throw new BadRequestException({ message: "Some users are not members of this workspace", code: "teams.not_members", userIds: missing });
    }
    return ids;
  }

  private async get(workspaceId: string, id: string) {
    const t = await this.prisma.team.findFirst({ where: { id, workspaceId }, include: TEAM_INCLUDE });
    if (!t) throw new NotFoundException("Team not found");
    return t;
  }

  async create(workspaceId: string, dto: TeamInput) {
    this.validate(dto, true);
    const userIds = dto.userIds !== undefined ? await this.assertMembers(workspaceId, dto.userIds) : [];
    try {
      const team = await this.prisma.team.create({
        data: {
          workspaceId,
          name: dto.name!.trim(),
          description: dto.description?.trim() || null,
          assignmentMode: dto.assignmentMode ?? "manual",
          onlineOnly: dto.onlineOnly ?? false,
          maxOpen: dto.maxOpen ?? null,
        },
      });
      if (userIds.length) {
        await this.prisma.teamMember.createMany({ data: userIds.map((userId) => ({ teamId: team.id, userId })), skipDuplicates: true });
      }
      return shapeTeam(await this.get(workspaceId, team.id));
    } catch (e) {
      if (isP2002(e)) throw new ConflictException({ message: "A team with this name exists", code: "teams.name_taken" });
      throw e;
    }
  }

  async update(workspaceId: string, id: string, dto: TeamInput) {
    this.validate(dto, false);
    await this.get(workspaceId, id);
    const data: Prisma.TeamUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.description !== undefined) data.description = dto.description?.trim() || null;
    if (dto.assignmentMode !== undefined) data.assignmentMode = dto.assignmentMode;
    if (dto.onlineOnly !== undefined) data.onlineOnly = !!dto.onlineOnly;
    if (dto.maxOpen !== undefined) data.maxOpen = dto.maxOpen;
    try {
      if (Object.keys(data).length) await this.prisma.team.update({ where: { id }, data });
    } catch (e) {
      if (isP2002(e)) throw new ConflictException({ message: "A team with this name exists", code: "teams.name_taken" });
      throw e;
    }
    return shapeTeam(await this.get(workspaceId, id));
  }

  async remove(workspaceId: string, id: string) {
    await this.get(workspaceId, id);
    // Conversation.teamId is ON DELETE SET NULL; members cascade.
    await this.prisma.team.delete({ where: { id } });
    return { ok: true as const };
  }

  async setMembers(workspaceId: string, id: string, userIds: unknown) {
    await this.get(workspaceId, id);
    const ids = await this.assertMembers(workspaceId, userIds);
    await this.prisma.$transaction([
      this.prisma.teamMember.deleteMany({ where: { teamId: id, userId: { notIn: ids } } }),
      this.prisma.teamMember.createMany({ data: ids.map((userId) => ({ teamId: id, userId })), skipDuplicates: true }),
    ]);
    return shapeTeam(await this.get(workspaceId, id));
  }
}
