import { Injectable, Logger, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PermissionService } from "../permissions/permission.service";
import type { Viewer } from "../permissions/visibility";
import { PrismaService } from "../prisma/prisma.service";
import { RealtimeService } from "../realtime/realtime.service";

export const CONVERSATION_EVENT_TYPES = [
  "opened",
  "closed",
  "reopened",
  "snoozed",
  "unsnoozed",
  "assigned",
  "unassigned",
  "team_assigned",
  "lifecycle_changed",
  "workflow_started",
  "workflow_ended",
  "collaborator_added",
  "collaborator_removed",
  "ad_referral",
  "capi_sent",
  "capi_failed",
  "order_created",
  "blocked",
  "unblocked",
  "takeover",
  "ai_handback",
] as const;
export type ConversationEventType = (typeof CONVERSATION_EVENT_TYPES)[number];

export type EventActorType = "user" | "ai" | "workflow" | "system" | "api" | "contact";
export interface EventActor {
  type: EventActorType;
  id?: string | null;
}

export interface RecordEventInput {
  workspaceId: string;
  conversationId: string;
  contactId?: string | null;
  type: ConversationEventType;
  actor: EventActor;
  data?: Record<string, unknown>;
}

/** Realtime event name the inbox listens to for timeline updates. */
export const CONVERSATION_EVENT_REALTIME = "conversation.event";

/**
 * respond.io parity: the system-event log shown on the conversation timeline
 * ("Assigned to Roaa by Workflow X", "Lifecycle Hot Lead → Payment by Noor",
 * "Meta Conversions API Purchase sent"…) and a fact source for reports.
 *
 * `record` never throws: an event that fails to write must not break the
 * action that produced it.
 */
@Injectable()
export class ConversationEventsService {
  private readonly log = new Logger(ConversationEventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() private readonly perm?: PermissionService,
  ) {}

  async record(input: RecordEventInput): Promise<{ id: string } | null> {
    try {
      const row = await this.prisma.conversationEvent.create({
        data: {
          workspaceId: input.workspaceId,
          conversationId: input.conversationId,
          contactId: input.contactId ?? null,
          type: input.type,
          actorType: input.actor.type,
          actorId: input.actor.id ?? null,
          data: (input.data ?? {}) as Prisma.InputJsonValue,
        },
      });
      this.realtime?.emitToWorkspace(input.workspaceId, CONVERSATION_EVENT_REALTIME, {
        conversationId: input.conversationId,
        event: shapeEvent(row),
      });
      return { id: row.id };
    } catch (e) {
      this.log.warn(
        `conversation event write failed type=${input.type} conv=${input.conversationId}: ${(e as Error).message}`,
      );
      return null;
    }
  }

  /** Timeline events for one conversation, oldest first (viewer-scoped). */
  async list(workspaceId: string, conversationId: string, viewer?: Viewer | null, opts: { limit?: number } = {}) {
    await this.perm?.assertConversationVisible(workspaceId, conversationId, viewer);
    const rows = await this.prisma.conversationEvent.findMany({
      where: { workspaceId, conversationId },
      orderBy: { createdAt: "asc" },
      take: Math.min(Math.max(opts.limit ?? 500, 1), 1000),
    });
    return rows.map(shapeEvent);
  }
}

export function shapeEvent(row: {
  id: string;
  conversationId: string;
  contactId: string | null;
  type: string;
  actorType: string;
  actorId: string | null;
  data: unknown;
  createdAt: Date;
}) {
  return {
    id: row.id,
    conversationId: row.conversationId,
    contactId: row.contactId,
    type: row.type,
    actor: { type: row.actorType, id: row.actorId },
    data: (row.data ?? {}) as Record<string, unknown>,
    at: row.createdAt.toISOString(),
  };
}
