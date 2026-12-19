import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import { ConversationEventsService, type EventActor } from "../conversation-events/conversation-events.service";
import { PrismaService } from "../prisma/prisma.service";
import { RealtimeService } from "../realtime/realtime.service";

function isP2002(e: unknown): boolean {
  return (e as { code?: string })?.code === "P2002";
}

/**
 * respond.io parity: conversation collaborators. A collaborator follows the
 * conversation and can see it even under "assigned-only" visibility
 * (permissions/visibility.ts). A member @mentioned in a note on the
 * conversation is added automatically (NotesService).
 */
@Injectable()
export class CollaboratorsService {
  private readonly log = new Logger(CollaboratorsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly timeline?: ConversationEventsService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  private async conv(workspaceId: string, conversationId: string) {
    const c = await this.prisma.conversation.findFirst({
      where: { id: conversationId, workspaceId },
      select: { id: true, contactId: true, channel: true, assigneeId: true },
    });
    if (!c) throw new NotFoundException("Conversation not found");
    return c;
  }

  async list(workspaceId: string, conversationId: string) {
    await this.conv(workspaceId, conversationId);
    const rows = await this.prisma.conversationCollaborator.findMany({
      where: { conversationId },
      orderBy: { createdAt: "asc" },
      include: { user: { select: { id: true, name: true, initials: true, color: true, status: true } } },
    });
    return rows.map((r) => ({
      userId: r.userId,
      name: r.user.name,
      initials: r.user.initials,
      color: r.user.color,
      status: r.user.status,
      addedById: r.addedById,
      createdAt: r.createdAt,
    }));
  }

  /** Adds one member. Idempotent: an existing collaborator is `added: false`. */
  async add(workspaceId: string, conversationId: string, userId: string, actor: EventActor) {
    if (typeof userId !== "string" || !userId) {
      throw new BadRequestException({ message: "userId is required", code: "collaborators.user_required" });
    }
    const c = await this.conv(workspaceId, conversationId);
    const member = await this.prisma.workspaceMember.findFirst({
      where: { workspaceId, userId },
      select: { user: { select: { name: true } } },
    });
    if (!member) throw new BadRequestException({ message: "User is not a member of this workspace", code: "collaborators.not_member" });
    try {
      await this.prisma.conversationCollaborator.create({
        data: { conversationId: c.id, userId, addedById: actor.type === "user" ? (actor.id ?? null) : null },
      });
    } catch (e) {
      if (isP2002(e)) return { added: false };
      throw e;
    }
    await this.timeline?.record({
      workspaceId,
      conversationId: c.id,
      contactId: c.contactId,
      type: "collaborator_added",
      actor,
      data: { userId, userName: member.user?.name ?? null },
    });
    this.realtime?.emitToWorkspace(workspaceId, "inbox.activity", { channel: c.channel, conversationId: c.id });
    return { added: true };
  }

  async remove(workspaceId: string, conversationId: string, userId: string, actor: EventActor) {
    const c = await this.conv(workspaceId, conversationId);
    const res = await this.prisma.conversationCollaborator.deleteMany({ where: { conversationId: c.id, userId } });
    if (res.count > 0) {
      const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
      await this.timeline?.record({
        workspaceId,
        conversationId: c.id,
        contactId: c.contactId,
        type: "collaborator_removed",
        actor,
        data: { userId, userName: u?.name ?? null },
      });
      this.realtime?.emitToWorkspace(workspaceId, "inbox.activity", { channel: c.channel, conversationId: c.id });
    }
    return { removed: res.count > 0 };
  }

  /**
   * Best-effort: adds every workspace member in `userIds` (except the
   * assignee, who already owns it) as a collaborator. Used by the note
   * @mention hook; never throws. A conversationId that is not a DB
   * conversation of the workspace (an opaque provider thread id) is ignored.
   */
  async addMentioned(workspaceId: string, conversationId: string, userIds: string[], actorUserId: string | null): Promise<string[]> {
    const added: string[] = [];
    try {
      if (!userIds.length) return added;
      const c = await this.prisma.conversation.findFirst({
        where: { id: conversationId, workspaceId },
        select: { id: true, assigneeId: true },
      });
      if (!c) return added;
      const actor: EventActor = actorUserId ? { type: "user", id: actorUserId } : { type: "system" };
      for (const id of [...new Set(userIds)]) {
        if (id === c.assigneeId) continue;
        try {
          const r = await this.add(workspaceId, c.id, id, actor);
          if (r.added) added.push(id);
        } catch {
          /* not a member: the mention warns about it */
        }
      }
    } catch (e) {
      this.log.warn(`mention collaborator hook failed conv=${conversationId}: ${(e as Error).message}`);
    }
    return added;
  }
}
