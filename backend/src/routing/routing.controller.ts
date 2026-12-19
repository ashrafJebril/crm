import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from "@nestjs/common";
import { CurrentUserId, CurrentViewer, CurrentWorkspace } from "../common/current-workspace.decorator";
import type { EventActor } from "../conversation-events/conversation-events.service";
import type { AssignTarget } from "../parity/parity-contracts";
import { PermissionService } from "../permissions/permission.service";
import type { Viewer } from "../permissions/visibility";
import { PrismaService } from "../prisma/prisma.service";
import { AssignmentService } from "./assignment.service";
import { ClosingCategoriesService } from "./closing-categories.service";
import { CollaboratorsService } from "./collaborators.service";
import { ConversationStateService } from "./conversation-state.service";
import {
  AddCollaboratorDto,
  AssignConversationDto,
  CloseConversationDto,
  ConversationSettingsDto,
  CreateClosingCategoryDto,
  CreateTeamDto,
  SnoozeConversationDto,
  TeamMembersDto,
  UpdateClosingCategoryDto,
  UpdateTeamDto,
} from "./routing.dto";
import { TeamsService } from "./teams.service";

const PICK_MODES = ["round_robin", "least_open"];

/** Validates the `{ target }` body of POST /conversations/:id/assign. */
export function parseAssignTarget(raw: unknown): AssignTarget {
  const t = (raw ?? {}) as Record<string, unknown>;
  const bad = (msg: string) => new BadRequestException({ message: msg, code: "assign.target" });
  const optBool = (v: unknown) => (v === undefined ? undefined : v === true);
  switch (t.type) {
    case "user":
      if (typeof t.userId !== "string" || !t.userId) throw bad("target.userId is required");
      return { type: "user", userId: t.userId };
    case "team":
      if (typeof t.teamId !== "string" || !t.teamId) throw bad("target.teamId is required");
      if (t.mode !== undefined && ![...PICK_MODES, "manual"].includes(t.mode as string)) throw bad("target.mode is invalid");
      return {
        type: "team",
        teamId: t.teamId,
        ...(t.mode !== undefined ? { mode: t.mode as "round_robin" | "least_open" | "manual" } : {}),
        ...(t.onlineOnly !== undefined ? { onlineOnly: optBool(t.onlineOnly) } : {}),
      };
    case "workspace":
      if (t.mode !== undefined && !PICK_MODES.includes(t.mode as string)) throw bad("target.mode is invalid");
      return {
        type: "workspace",
        ...(t.mode !== undefined ? { mode: t.mode as "round_robin" | "least_open" } : {}),
        ...(t.onlineOnly !== undefined ? { onlineOnly: optBool(t.onlineOnly) } : {}),
      };
    case "ai":
      return { type: "ai" };
    case "unassign":
      return { type: "unassign" };
    default:
      throw bad("target.type must be user, team, workspace, ai or unassign");
  }
}

/** The state fields every conversation action returns. */
export const STATE_SELECT = {
  id: true,
  status: true,
  version: true,
  assigneeId: true,
  teamId: true,
  aiEnabled: true,
  aiPausedAt: true,
  snoozedUntil: true,
  openedAt: true,
  openedSource: true,
  closedAt: true,
  closedBySource: true,
  closedById: true,
  closingSummary: true,
  closingCategory: { select: { id: true, name: true } },
} as const;

@Controller("conversations")
export class RoutingConversationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly state: ConversationStateService,
    private readonly assignment: AssignmentService,
    private readonly collaborators: CollaboratorsService,
    private readonly perm: PermissionService,
  ) {}

  /** 404 for a conversation the viewer cannot see (or that is not in the workspace). */
  private async visible(workspaceId: string, id: string, viewer: Viewer) {
    await this.perm.assertConversationVisible(workspaceId, id, viewer);
  }

  private async snapshot(workspaceId: string, id: string) {
    return this.prisma.conversation.findFirst({ where: { id, workspaceId }, select: STATE_SELECT });
  }

  private actor(userId: string): EventActor {
    return { type: "user", id: userId };
  }

  @Post(":id/close")
  async close(
    @CurrentWorkspace() ws: string,
    @CurrentUserId() userId: string,
    @CurrentViewer() viewer: Viewer,
    @Param("id") id: string,
    @Body() dto: CloseConversationDto,
  ) {
    await this.visible(ws, id, viewer);
    const res = await this.state.closeConversation(ws, id, {
      source: "user",
      actorId: userId,
      categoryId: dto.categoryId ?? null,
      categoryName: dto.categoryName ?? null,
      summary: dto.summary ?? null,
    });
    return { ok: true, changed: res.changed, conversation: await this.snapshot(ws, id) };
  }

  @Post(":id/open")
  async open(@CurrentWorkspace() ws: string, @CurrentUserId() userId: string, @CurrentViewer() viewer: Viewer, @Param("id") id: string) {
    await this.visible(ws, id, viewer);
    const res = await this.state.openConversation(ws, id, { source: "user", actorId: userId });
    return { ok: true, changed: res.changed, conversation: await this.snapshot(ws, id) };
  }

  @Post(":id/snooze")
  async snooze(
    @CurrentWorkspace() ws: string,
    @CurrentUserId() userId: string,
    @CurrentViewer() viewer: Viewer,
    @Param("id") id: string,
    @Body() dto: SnoozeConversationDto,
  ) {
    await this.visible(ws, id, viewer);
    await this.state.snooze(ws, id, new Date(dto.until), userId);
    return { ok: true, conversation: await this.snapshot(ws, id) };
  }

  @Post(":id/unsnooze")
  async unsnooze(@CurrentWorkspace() ws: string, @CurrentUserId() userId: string, @CurrentViewer() viewer: Viewer, @Param("id") id: string) {
    await this.visible(ws, id, viewer);
    const res = await this.state.unsnooze(ws, id, { reason: "user", actorId: userId });
    return { ok: true, changed: res.changed, conversation: await this.snapshot(ws, id) };
  }

  @Post(":id/assign")
  async assign(
    @CurrentWorkspace() ws: string,
    @CurrentUserId() userId: string,
    @CurrentViewer() viewer: Viewer,
    @Param("id") id: string,
    @Body() dto: AssignConversationDto,
  ) {
    const target = parseAssignTarget(dto.target);
    await this.visible(ws, id, viewer);
    const res = await this.assignment.assign(ws, id, target, this.actor(userId));
    return { ...res, conversation: await this.snapshot(ws, id) };
  }

  @Post(":id/takeover")
  async takeover(@CurrentWorkspace() ws: string, @CurrentUserId() userId: string, @CurrentViewer() viewer: Viewer, @Param("id") id: string) {
    await this.visible(ws, id, viewer);
    const res = await this.assignment.takeover(ws, id, userId);
    return { ...res, conversation: await this.snapshot(ws, id) };
  }

  @Post(":id/handback")
  async handback(@CurrentWorkspace() ws: string, @CurrentUserId() userId: string, @CurrentViewer() viewer: Viewer, @Param("id") id: string) {
    await this.visible(ws, id, viewer);
    const res = await this.assignment.handback(ws, id, this.actor(userId));
    return { ...res, conversation: await this.snapshot(ws, id) };
  }

  @Get(":id/collaborators")
  async listCollaborators(@CurrentWorkspace() ws: string, @CurrentViewer() viewer: Viewer, @Param("id") id: string) {
    await this.visible(ws, id, viewer);
    return this.collaborators.list(ws, id);
  }

  @Post(":id/collaborators")
  async addCollaborator(
    @CurrentWorkspace() ws: string,
    @CurrentUserId() userId: string,
    @CurrentViewer() viewer: Viewer,
    @Param("id") id: string,
    @Body() dto: AddCollaboratorDto,
  ) {
    await this.visible(ws, id, viewer);
    await this.collaborators.add(ws, id, dto.userId, this.actor(userId));
    return this.collaborators.list(ws, id);
  }

  @Delete(":id/collaborators/:userId")
  async removeCollaborator(
    @CurrentWorkspace() ws: string,
    @CurrentUserId() me: string,
    @CurrentViewer() viewer: Viewer,
    @Param("id") id: string,
    @Param("userId") userId: string,
  ) {
    await this.visible(ws, id, viewer);
    await this.collaborators.remove(ws, id, userId, this.actor(me));
    return this.collaborators.list(ws, id);
  }
}

@Controller("settings/conversations")
export class ConversationSettingsController {
  constructor(private readonly svc: ClosingCategoriesService) {}

  @Get() get(@CurrentWorkspace() ws: string) {
    return this.svc.getSettings(ws);
  }

  @Patch() update(@CurrentWorkspace() ws: string, @Body() dto: ConversationSettingsDto) {
    return this.svc.updateSettings(ws, dto);
  }
}

@Controller("closing-categories")
export class ClosingCategoriesController {
  constructor(private readonly svc: ClosingCategoriesService) {}

  /** `?archived=1` includes archived categories (the settings screen). */
  @Get() list(@CurrentWorkspace() ws: string, @Query("archived") archived?: string) {
    return this.svc.list(ws, { includeArchived: archived === "1" || archived === "true" });
  }

  @Post() create(@CurrentWorkspace() ws: string, @Body() dto: CreateClosingCategoryDto) {
    return this.svc.create(ws, dto);
  }

  @Patch(":id") update(@CurrentWorkspace() ws: string, @Param("id") id: string, @Body() dto: UpdateClosingCategoryDto) {
    return this.svc.update(ws, id, dto);
  }

  @Delete(":id") remove(@CurrentWorkspace() ws: string, @Param("id") id: string) {
    return this.svc.archive(ws, id);
  }
}

@Controller("teams")
export class TeamsController {
  constructor(private readonly svc: TeamsService) {}

  @Get() list(@CurrentWorkspace() ws: string) {
    return this.svc.list(ws);
  }

  @Post() create(@CurrentWorkspace() ws: string, @Body() dto: CreateTeamDto) {
    return this.svc.create(ws, dto);
  }

  @Patch(":id") update(@CurrentWorkspace() ws: string, @Param("id") id: string, @Body() dto: UpdateTeamDto) {
    return this.svc.update(ws, id, dto);
  }

  @Delete(":id") remove(@CurrentWorkspace() ws: string, @Param("id") id: string) {
    return this.svc.remove(ws, id);
  }

  @Put(":id/members") setMembers(@CurrentWorkspace() ws: string, @Param("id") id: string, @Body() dto: TeamMembersDto) {
    return this.svc.setMembers(ws, id, dto.userIds);
  }
}
