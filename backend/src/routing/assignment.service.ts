import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma } from "@prisma/client";
import {
  ConversationEventsService,
  type ConversationEventType,
  type EventActor,
} from "../conversation-events/conversation-events.service";
import { applyConversationAssignment } from "../conversations/assign-conversation";
import { NotificationsService } from "../notifications/notifications.service";
import type { AssignTarget, AssignmentServiceContract } from "../parity/parity-contracts";
import { PrismaService } from "../prisma/prisma.service";
import { RealtimeService } from "../realtime/realtime.service";
import { OPEN_STATUSES } from "./routing-constants";

export type PickMode = "round_robin" | "least_open";

export interface Candidate {
  userId: string;
  /** User.status: online | away | offline. */
  status: string;
  /** Open conversations currently assigned. */
  open: number;
}

/**
 * Picks the next assignee. `candidates` are in their stable order (team
 * membership / workspace join order).
 *  - onlineOnly keeps members whose status is "online";
 *  - maxOpen keeps members with fewer open conversations than the cap;
 *  - round_robin walks the list starting after `pointer` (the last member
 *    that received one) and takes the first eligible member;
 *  - least_open takes the eligible member with the fewest open conversations,
 *    ties broken in round-robin order after `pointer`.
 * null when nobody qualifies.
 */
export function pickAssignee(
  candidates: Candidate[],
  opts: { mode: PickMode; onlineOnly?: boolean; maxOpen?: number | null; pointer?: string | null },
): string | null {
  const n = candidates.length;
  if (n === 0) return null;
  const start = opts.pointer ? candidates.findIndex((c) => c.userId === opts.pointer) : -1;
  const ordered: Candidate[] = [];
  for (let i = 1; i <= n; i++) ordered.push(candidates[(((start + i) % n) + n) % n]);
  const eligible = ordered.filter(
    (c) =>
      (!opts.onlineOnly || c.status === "online") &&
      (opts.maxOpen == null || c.open < opts.maxOpen),
  );
  if (eligible.length === 0) return null;
  if (opts.mode === "round_robin") return eligible[0].userId;
  let best = eligible[0];
  for (const c of eligible) if (c.open < best.open) best = c;
  return best.userId;
}

const CONV_SELECT = {
  id: true,
  contactId: true,
  channel: true,
  assigneeId: true,
  teamId: true,
  aiEnabled: true,
  aiPausedAt: true,
  version: true,
  updatedAt: true,
} satisfies Prisma.ConversationSelect;
type Conv = Prisma.ConversationGetPayload<{ select: typeof CONV_SELECT }>;

export interface AssignResult {
  assigned: boolean;
  userId: string | null;
  teamId: string | null;
}

/**
 * respond.io parity: conversation assignment — to a user, a team (round robin
 * / least open / manual queue), the whole workspace, the AI agent, or nobody.
 * The ownership write itself is `applyConversationAssignment`, so the
 * version bump, `inbox.activity`, the assignment notification and the
 * `conversation.assigned` webhook behave exactly as before.
 */
@Injectable()
export class AssignmentService implements AssignmentServiceContract {
  private readonly log = new Logger(AssignmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    @Optional() private readonly timeline?: ConversationEventsService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  private async load(workspaceId: string, conversationId: string): Promise<Conv> {
    const conv = await this.prisma.conversation.findFirst({ where: { id: conversationId, workspaceId }, select: CONV_SELECT });
    if (!conv) throw new NotFoundException("Conversation not found");
    return conv;
  }

  private async write(
    workspaceId: string,
    conv: Conv,
    assigneeId: string | null | undefined,
    actor: EventActor,
    extraData: Prisma.ConversationUncheckedUpdateManyInput = {},
  ) {
    const { count } = await applyConversationAssignment(
      { prisma: this.prisma, realtime: this.realtime, notifications: this.notifications, events: this.events },
      {
        workspaceId,
        conversationId: conv.id,
        assigneeId,
        actorId: actor.type === "user" ? (actor.id ?? undefined) : undefined,
        extraData,
        preserveUpdatedAt: true,
        current: { assigneeId: conv.assigneeId, updatedAt: conv.updatedAt, version: conv.version },
      },
    );
    if (count === 0) throw new NotFoundException("Conversation not found");
  }

  private record(workspaceId: string, conv: Conv, type: ConversationEventType, actor: EventActor, data: Record<string, unknown>) {
    return this.timeline?.record({ workspaceId, conversationId: conv.id, contactId: conv.contactId, type, actor, data });
  }

  private async userName(userId: string | null): Promise<string | null> {
    if (!userId) return null;
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    return u?.name ?? null;
  }

  private async assertMember(workspaceId: string, userId: string) {
    const m = await this.prisma.workspaceMember.findFirst({ where: { workspaceId, userId }, select: { userId: true } });
    if (!m) throw new BadRequestException({ message: "assignee is not a member", code: "assign.not_member" });
  }

  /** Open conversations per user (for least_open and maxOpen). */
  private async openCounts(workspaceId: string, userIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (userIds.length === 0) return out;
    const rows = await this.prisma.conversation.groupBy({
      by: ["assigneeId"],
      where: { workspaceId, assigneeId: { in: userIds }, status: { in: [...OPEN_STATUSES] } },
      _count: { _all: true },
    });
    for (const r of rows) if (r.assigneeId) out.set(r.assigneeId, r._count._all);
    return out;
  }

  private async candidates(workspaceId: string, userIds: string[]): Promise<Candidate[]> {
    if (userIds.length === 0) return [];
    const [users, open] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, status: true } }),
      this.openCounts(workspaceId, userIds),
    ]);
    const status = new Map(users.map((u) => [u.id, u.status]));
    return userIds.filter((id) => status.has(id)).map((id) => ({ userId: id, status: status.get(id) ?? "offline", open: open.get(id) ?? 0 }));
  }

  /** An AI-handled thread (agent on, not paused) that a person takes. */
  private humanTakesFromAi(conv: Conv): Prisma.ConversationUncheckedUpdateManyInput {
    return conv.aiEnabled && !conv.aiPausedAt ? { aiPausedAt: new Date() } : {};
  }

  async assign(workspaceId: string, conversationId: string, target: AssignTarget, actor: EventActor): Promise<AssignResult> {
    const conv = await this.load(workspaceId, conversationId);
    switch (target?.type) {
      case "user":
        return this.toUser(workspaceId, conv, target.userId, actor);
      case "team":
        return this.toTeam(workspaceId, conv, target, actor);
      case "workspace":
        return this.toWorkspace(workspaceId, conv, target, actor);
      case "ai":
        return this.toAi(workspaceId, conv, actor, "assigned");
      case "unassign": {
        await this.write(workspaceId, conv, null, actor);
        if (conv.assigneeId) {
          await this.record(workspaceId, conv, "unassigned", actor, {
            userId: conv.assigneeId,
            userName: await this.userName(conv.assigneeId),
            teamId: conv.teamId,
            mode: "manual",
          });
        }
        return { assigned: true, userId: null, teamId: conv.teamId };
      }
      default:
        throw new BadRequestException({ message: "Unknown assignment target", code: "assign.target" });
    }
  }

  private async toUser(workspaceId: string, conv: Conv, userId: string, actor: EventActor, mode = "manual"): Promise<AssignResult> {
    if (typeof userId !== "string" || !userId) throw new BadRequestException({ message: "userId is required", code: "assign.user_required" });
    await this.assertMember(workspaceId, userId);
    await this.write(workspaceId, conv, userId, actor, this.humanTakesFromAi(conv));
    if (userId !== conv.assigneeId) {
      await this.record(workspaceId, conv, "assigned", actor, {
        userId,
        userName: await this.userName(userId),
        teamId: conv.teamId,
        teamName: null,
        mode,
      });
    }
    return { assigned: true, userId, teamId: conv.teamId };
  }

  private async toAi(workspaceId: string, conv: Conv, actor: EventActor, event: "assigned" | "ai_handback"): Promise<AssignResult> {
    await this.write(workspaceId, conv, null, actor, { aiEnabled: true, aiPausedAt: null });
    await this.record(workspaceId, conv, event, actor, {
      userId: null,
      userName: null,
      ai: true,
      previousUserId: conv.assigneeId,
      teamId: conv.teamId,
      mode: "ai",
    });
    return { assigned: true, userId: null, teamId: conv.teamId };
  }

  private async toTeam(
    workspaceId: string,
    conv: Conv,
    target: Extract<AssignTarget, { type: "team" }>,
    actor: EventActor,
  ): Promise<AssignResult> {
    let team = await this.prisma.team.findFirst({
      where: { id: target.teamId, workspaceId },
      include: { members: { orderBy: [{ createdAt: "asc" }, { userId: "asc" }], select: { userId: true } } },
    });
    if (!team) throw new NotFoundException("Team not found");
    const mode = (target.mode ?? team.assignmentMode ?? "manual") as "manual" | PickMode;
    const onlineOnly = target.onlineOnly ?? team.onlineOnly;
    let picked: string | null = null;

    if (mode === "manual") {
      // Manual: the conversation waits in the team queue (a member who
      // already owns it keeps it).
      const memberIds = new Set(team.members.map((m) => m.userId));
      picked = conv.assigneeId && memberIds.has(conv.assigneeId) ? conv.assigneeId : null;
    } else {
      // The round-robin pointer is compare-and-set, so two concurrent
      // assignments never hand the same "next" member both conversations.
      for (let attempt = 0; attempt < 3 && team; attempt++) {
        const cands = await this.candidates(workspaceId, team.members.map((m) => m.userId));
        picked = pickAssignee(cands, { mode, onlineOnly, maxOpen: team.maxOpen, pointer: team.lastAssignedUserId });
        if (!picked) break;
        const cas = await this.prisma.team.updateMany({
          where: { id: team.id, workspaceId, lastAssignedUserId: team.lastAssignedUserId },
          data: { lastAssignedUserId: picked },
        });
        if (cas.count === 1) break;
        team = await this.prisma.team.findFirst({
          where: { id: target.teamId, workspaceId },
          include: { members: { orderBy: [{ createdAt: "asc" }, { userId: "asc" }], select: { userId: true } } },
        });
        picked = null;
      }
      if (!team) throw new NotFoundException("Team not found");
    }

    const extra: Prisma.ConversationUncheckedUpdateManyInput = { teamId: team.id };
    if (picked && picked !== conv.assigneeId) Object.assign(extra, this.humanTakesFromAi(conv));
    await this.write(workspaceId, conv, picked, actor, extra);

    if (team.id !== conv.teamId) {
      await this.record(workspaceId, conv, "team_assigned", actor, { teamId: team.id, teamName: team.name, mode });
    }
    if (picked && picked !== conv.assigneeId) {
      await this.record(workspaceId, conv, "assigned", actor, {
        userId: picked,
        userName: await this.userName(picked),
        teamId: team.id,
        teamName: team.name,
        mode,
      });
    } else if (!picked && conv.assigneeId) {
      await this.record(workspaceId, conv, "unassigned", actor, {
        userId: conv.assigneeId,
        userName: await this.userName(conv.assigneeId),
        teamId: team.id,
        teamName: team.name,
        mode,
      });
    }
    const assigned = mode === "manual" ? true : picked !== null;
    return { assigned, userId: picked, teamId: team.id };
  }

  private async toWorkspace(
    workspaceId: string,
    conv: Conv,
    target: Extract<AssignTarget, { type: "workspace" }>,
    actor: EventActor,
  ): Promise<AssignResult> {
    const mode: PickMode = target.mode ?? "round_robin";
    const members = await this.prisma.workspaceMember.findMany({
      where: { workspaceId },
      orderBy: [{ createdAt: "asc" }, { userId: "asc" }],
      select: { userId: true, role: true },
    });
    // A Viewer cannot reply, so never receives conversations.
    const ids = members.filter((m) => (m.role ?? "").toLowerCase() !== "viewer").map((m) => m.userId);
    const last = await this.prisma.conversationEvent.findFirst({
      where: { workspaceId, type: "assigned", data: { path: ["scope"], equals: "workspace" } },
      orderBy: { createdAt: "desc" },
      select: { data: true },
    });
    const pointer = ((last?.data ?? {}) as { userId?: string }).userId ?? null;
    const cands = await this.candidates(workspaceId, ids);
    const picked = pickAssignee(cands, { mode, onlineOnly: target.onlineOnly, pointer });
    if (!picked) return { assigned: false, userId: null, teamId: conv.teamId };
    await this.write(workspaceId, conv, picked, actor, this.humanTakesFromAi(conv));
    await this.record(workspaceId, conv, "assigned", actor, {
      userId: picked,
      userName: await this.userName(picked),
      teamId: conv.teamId,
      teamName: null,
      mode,
      scope: "workspace",
    });
    return { assigned: true, userId: picked, teamId: conv.teamId };
  }

  /** Assign to me and pause the AI agent (respond.io "Take over"). */
  async takeover(workspaceId: string, conversationId: string, userId: string): Promise<AssignResult> {
    const conv = await this.load(workspaceId, conversationId);
    await this.assertMember(workspaceId, userId);
    const actor: EventActor = { type: "user", id: userId };
    await this.write(workspaceId, conv, userId, actor, { aiPausedAt: new Date() });
    await this.record(workspaceId, conv, "takeover", actor, {
      userId,
      userName: await this.userName(userId),
      previousUserId: conv.assigneeId,
      teamId: conv.teamId,
      mode: "takeover",
    });
    return { assigned: true, userId, teamId: conv.teamId };
  }

  /** Hand the conversation back to the AI agent. */
  async handback(workspaceId: string, conversationId: string, actor: EventActor): Promise<AssignResult> {
    const conv = await this.load(workspaceId, conversationId);
    return this.toAi(workspaceId, conv, actor, "ai_handback");
  }
}
