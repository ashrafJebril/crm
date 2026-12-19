/**
 * respond.io parity: service contracts between workstreams.
 *
 * Each workstream PROVIDES its token from its @Global module
 * (`{ provide: TOKEN, useExisting: ConcreteService }`) and CONSUMERS inject it
 * with `@Optional() @Inject(TOKEN)`, so modules compile and boot independently
 * and never import each other (no cycles).
 */
import type { EventActor } from "../conversation-events/conversation-events.service";

// ── parity:lifecycle-contacts (LifecycleStagesModule) ─────────────────────────
export const LIFECYCLE_SERVICE = Symbol("parity.LifecycleService");
export interface LifecycleServiceContract {
  /**
   * Move a contact to a stage (`toKey` = LifecycleStage.key; null clears it).
   * Validates the key against the workspace's stages, writes
   * ContactLifecycleHistory, records a `lifecycle_changed` ConversationEvent on
   * `opts.conversationId` (or the contact's latest conversation) and emits the
   * `lifecycle_updated` workflow trigger. A no-op (changed=false) when unchanged.
   */
  setContactLifecycle(
    workspaceId: string,
    contactId: string,
    toKey: string | null,
    actor: EventActor,
    opts?: { conversationId?: string | null },
  ): Promise<{ changed: boolean; from: string | null; to: string | null }>;
  /** Workspace stages ordered by position (active first, then lost). */
  listStages(workspaceId: string): Promise<Array<{ key: string; name: string; kind: string; isDefault: boolean; isWon: boolean; description: string | null; emoji: string | null }>>;
  /** True when the contact is blocked (blockedAt set). */
  isBlocked(workspaceId: string, contactId: string): Promise<boolean>;
}

// ── parity:routing (RoutingModule) ─────────────────────────────────────────────
export const CONVERSATION_STATE = Symbol("parity.ConversationState");
export type OpenSource = "contact" | "user" | "workflow" | "api" | "ad" | "widget" | "echo";
export type CloseSource = "user" | "workflow" | "ai" | "auto_close" | "api" | "merge";
export interface ConversationStateContract {
  /** Open (or reopen) a conversation. Records opened/reopened, emits conversation_opened. */
  open(workspaceId: string, conversationId: string, opts: { source: OpenSource; actorId?: string | null }): Promise<void>;
  /**
   * Close a conversation with optional closing notes. `categoryName` is matched
   * case-insensitively when `categoryId` is not given. Records `closed`, emits
   * conversation_closed. Enforces the workspace closingNoteMode only for source "user".
   */
  close(
    workspaceId: string,
    conversationId: string,
    opts: { source: CloseSource; actorId?: string | null; categoryId?: string | null; categoryName?: string | null; summary?: string | null },
  ): Promise<void>;
  snooze(workspaceId: string, conversationId: string, until: Date, actorId?: string | null): Promise<void>;
  /**
   * Call on EVERY stored inbound customer message (all channels/providers),
   * right after the message row is written. Updates lastIncomingAt, clears a
   * snooze, reopens a closed conversation, records events and emits
   * `conversation_opened` when the conversation was just created or reopened.
   * Returns `blocked: true` when the contact is blocked: the caller must then
   * skip AI replies, workflow triggers and unread bumps.
   */
  onInbound(
    workspaceId: string,
    conversationId: string,
    opts: { created: boolean; source?: OpenSource; messageId?: string | null; firstMessage?: string | null },
  ): Promise<{ blocked: boolean }>;
  /** Call on every staff (human) outbound message: anchors the auto-close timer. */
  onStaffOutbound(workspaceId: string, conversationId: string, opts: { userId?: string | null }): Promise<void>;
}

export const ASSIGNMENT_SERVICE = Symbol("parity.AssignmentService");
export type AssignTarget =
  | { type: "user"; userId: string }
  | { type: "team"; teamId: string; mode?: "round_robin" | "least_open" | "manual"; onlineOnly?: boolean }
  | { type: "workspace"; mode?: "round_robin" | "least_open"; onlineOnly?: boolean }
  | { type: "ai" }
  | { type: "unassign" };
export interface AssignmentServiceContract {
  /**
   * Assign a conversation. "ai" turns the AI agent on for the thread and clears
   * the human assignee. Team/workspace targets pick a member by the mode
   * (respecting onlineOnly / maxOpen); `assigned: false` when nobody qualified.
   * Records assignment events and keeps the existing webhook/notification behaviour.
   */
  assign(
    workspaceId: string,
    conversationId: string,
    target: AssignTarget,
    actor: EventActor,
  ): Promise<{ assigned: boolean; userId: string | null; teamId: string | null }>;
}

// ── parity:orders-capi (OrdersModule) ──────────────────────────────────────────
export const CAPI_SERVICE = Symbol("parity.CapiService");
export interface CapiServiceContract {
  /**
   * Queue a Meta Conversions API event (business_messaging). Idempotent on
   * (workspace, eventName, eventId). Returns the outbox row id, or null when
   * CAPI is disabled / the contact has no Meta identity (row stored as skipped).
   */
  enqueue(
    workspaceId: string,
    input: {
      eventName: "Purchase" | "Lead";
      contactId: string;
      conversationId?: string | null;
      orderId?: string | null;
      value?: number | null;
      currency?: string | null;
      eventId?: string | null;
    },
  ): Promise<{ id: string; status: string } | null>;
}

export const ORDERS_SERVICE = Symbol("parity.OrdersService");
export interface OrdersServiceContract {
  /** Create an order (attributed to an ad touch), queue CAPI Purchase, emit order_created. */
  create(
    workspaceId: string,
    input: { contactId: string; conversationId?: string | null; value: number; currency?: string | null; note?: string | null; items?: unknown },
    actor: EventActor,
  ): Promise<{ id: string; publicId: string; adReferralId: string | null }>;
}
