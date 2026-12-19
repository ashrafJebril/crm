import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma } from "@prisma/client";
import {
  ConversationEventsService,
  type ConversationEventType,
  type EventActor,
} from "../conversation-events/conversation-events.service";
import {
  LIFECYCLE_SERVICE,
  type CloseSource,
  type ConversationStateContract,
  type LifecycleServiceContract,
  type OpenSource,
} from "../parity/parity-contracts";
import { emitTrigger, type TriggerContact } from "../parity/parity-triggers";
import { PrismaService } from "../prisma/prisma.service";
import { RealtimeService } from "../realtime/realtime.service";
import { CLOSED_STATUSES, OPEN_STATUSES, isClosedStatus, isOpenStatus, type ClosingNoteMode } from "./routing-constants";

const CONV_SELECT = {
  id: true,
  workspaceId: true,
  contactId: true,
  channel: true,
  channelId: true,
  status: true,
  closedAt: true,
  snoozedUntil: true,
  openedAt: true,
  adSourceId: true,
  resolutionSummary: true,
  resolutionSentiment: true,
  updatedAt: true,
  contact: { select: { id: true, name: true, phone: true, email: true, lifecycle: true, blockedAt: true } },
} satisfies Prisma.ConversationSelect;

type LoadedConv = Prisma.ConversationGetPayload<{ select: typeof CONV_SELECT }>;

export interface CloseOpts {
  source: CloseSource;
  actorId?: string | null;
  categoryId?: string | null;
  categoryName?: string | null;
  summary?: string | null;
  /** Internal: PATCH status "resolved" closes into "resolved" (default "closed"). */
  asStatus?: "closed" | "resolved";
  /** Internal: extra claim conditions for the write (the auto-close sweep). */
  guard?: Prisma.ConversationWhereInput;
}

export interface ResolvedCategory {
  id: string;
  name: string;
  outcome: string;
  lostStageKey: string | null;
}

/** Who did it, as a timeline actor. */
export function closeActor(source: CloseSource | OpenSource, actorId?: string | null): EventActor {
  switch (source) {
    case "user":
      return { type: "user", id: actorId ?? null };
    case "workflow":
      return { type: "workflow", id: actorId ?? null };
    case "ai":
      return { type: "ai", id: actorId ?? null };
    case "api":
      return { type: "api", id: actorId ?? null };
    case "contact":
    case "ad":
    case "widget":
      return { type: "contact", id: null };
    default:
      return { type: "system", id: actorId ?? null };
  }
}

function triggerContact(c: LoadedConv["contact"]): TriggerContact {
  return { id: c.id, name: c.name, phone: c.phone, email: c.email, lifecycle: c.lifecycle };
}

/**
 * respond.io parity: the conversation session state machine (open / close /
 * snooze), closing notes, and the inbound/outbound bookkeeping the auto-close
 * timer reads. Every transition records a timeline event and fires the
 * matching workflow trigger. Writes are conditional (`updateMany` with the
 * state they expect), so concurrent callers and scheduler ticks never apply a
 * transition twice.
 */
@Injectable()
export class ConversationStateService implements ConversationStateContract {
  private readonly log = new Logger(ConversationStateService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly timeline?: ConversationEventsService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() @Inject(LIFECYCLE_SERVICE) private readonly lifecycle?: LifecycleServiceContract,
  ) {}

  private async load(workspaceId: string, conversationId: string): Promise<LoadedConv> {
    const conv = await this.prisma.conversation.findFirst({
      where: { id: conversationId, workspaceId },
      select: CONV_SELECT,
    });
    if (!conv) throw new NotFoundException("Conversation not found");
    return conv;
  }

  private record(conv: LoadedConv, type: ConversationEventType, actor: EventActor, data: Record<string, unknown> = {}) {
    return this.timeline?.record({
      workspaceId: conv.workspaceId,
      conversationId: conv.id,
      contactId: conv.contactId,
      type,
      actor,
      data,
    });
  }

  private activity(conv: { workspaceId: string; id: string; channel: string; channelId?: string | null }) {
    this.realtime?.emitToWorkspace(conv.workspaceId, "inbox.activity", {
      channel: conv.channel,
      ...(conv.channelId ? { channelId: conv.channelId } : {}),
      conversationId: conv.id,
    });
  }

  private triggerConv(conv: LoadedConv) {
    return { id: conv.id, channel: conv.channel, channelId: conv.channelId };
  }

  // ── closing notes ──────────────────────────────────────────────────────

  /**
   * The category a close names, by id or (case-insensitively) by name.
   * Unknown → 400 for a person; a workflow/AI naming a category that no longer
   * exists closes without one (an automation must not get stuck on a rename).
   */
  async resolveCategory(
    workspaceId: string,
    opts: { categoryId?: string | null; categoryName?: string | null; source: CloseSource },
  ): Promise<ResolvedCategory | null> {
    const id = opts.categoryId?.trim();
    const name = opts.categoryName?.trim();
    if (!id && !name) return null;
    const row = await this.prisma.closingCategory.findFirst({
      where: id
        ? { id, workspaceId, archivedAt: null }
        : { workspaceId, archivedAt: null, name: { equals: name, mode: "insensitive" } },
      select: { id: true, name: true, outcome: true, lostStageKey: true },
    });
    if (!row && (opts.source === "user" || opts.source === "api")) {
      throw new BadRequestException({ message: "Unknown closing category", code: "closing.category_unknown" });
    }
    return row ?? null;
  }

  /** Enforces Workspace.closingNoteMode (people only). Throws 400. */
  enforceClosingNotes(mode: string | null | undefined, category: ResolvedCategory | null, summary: string | null) {
    const m = (mode ?? "off") as ClosingNoteMode;
    if ((m === "category_required" || m === "all_required") && !category) {
      throw new BadRequestException({
        message: "A closing category is required to close this conversation",
        code: "closing.category_required",
      });
    }
    if (m === "all_required" && !summary) {
      throw new BadRequestException({
        message: "A closing summary is required to close this conversation",
        code: "closing.summary_required",
      });
    }
  }

  /**
   * Resolves the category and enforces the closing-note mode without writing:
   * PATCH /conversations/:id calls it before its own write so a missing
   * category is a 400 with nothing changed.
   */
  async checkClose(workspaceId: string, opts: CloseOpts): Promise<ResolvedCategory | null> {
    const category = await this.resolveCategory(workspaceId, opts);
    if (opts.source === "user") {
      const ws = await this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { closingNoteMode: true } });
      this.enforceClosingNotes(ws?.closingNoteMode, category, opts.summary?.trim() || null);
    }
    return category;
  }

  // ── transitions ────────────────────────────────────────────────────────

  async close(workspaceId: string, conversationId: string, opts: CloseOpts): Promise<void> {
    await this.closeConversation(workspaceId, conversationId, opts);
  }

  /** `close`, reporting whether this call applied the transition. */
  async closeConversation(workspaceId: string, conversationId: string, opts: CloseOpts): Promise<{ changed: boolean }> {
    const conv = await this.load(workspaceId, conversationId);
    const category = await this.checkClose(workspaceId, opts);
    const given = opts.summary?.trim() || null;
    const summary = given ?? conv.resolutionSummary ?? null;
    const target = opts.asStatus ?? "closed";
    const now = new Date();
    const res = await this.prisma.conversation.updateMany({
      where: { id: conv.id, workspaceId, status: { not: target }, ...(opts.guard ?? {}) },
      data: {
        status: target,
        statusChangedAt: now,
        closedAt: now,
        closedBySource: opts.source,
        closedById: opts.actorId ?? null,
        closingCategoryId: category?.id ?? null,
        closingSummary: summary,
        snoozedUntil: null,
        version: { increment: 1 },
        // Closing does not reorder the inbox (the list sorts by updatedAt).
        updatedAt: conv.updatedAt,
      },
    });
    if (res.count === 0) return { changed: false };

    const actor = closeActor(opts.source, opts.actorId);
    await this.record(conv, "closed", actor, {
      category: category ? { id: category.id, name: category.name, outcome: category.outcome } : null,
      summary,
      source: opts.source,
      ...(target !== "closed" ? { status: target } : {}),
    });
    this.activity(conv);

    if (category?.lostStageKey && this.lifecycle) {
      try {
        const stages = await this.lifecycle.listStages(workspaceId);
        const won = new Set(stages.filter((s) => s.isWon).map((s) => s.key));
        if (!won.has(conv.contact.lifecycle)) {
          await this.lifecycle.setContactLifecycle(workspaceId, conv.contactId, category.lostStageKey, actor, {
            conversationId: conv.id,
          });
        }
      } catch (e) {
        this.log.warn(`lost-stage move on close failed conv=${conv.id}: ${(e as Error).message}`);
      }
    }

    emitTrigger(this.events, workspaceId, "conversation_closed", {
      contact: triggerContact(conv.contact),
      conversation: this.triggerConv(conv),
      source: opts.source,
      category: category?.name ?? null,
      summary,
      sentiment: conv.resolutionSentiment ?? null,
    });
    return { changed: true };
  }

  async open(workspaceId: string, conversationId: string, opts: { source: OpenSource; actorId?: string | null }): Promise<void> {
    await this.openConversation(workspaceId, conversationId, opts);
  }

  /** `open`, reporting whether this call applied the transition. */
  async openConversation(
    workspaceId: string,
    conversationId: string,
    opts: { source: OpenSource; actorId?: string | null },
  ): Promise<{ changed: boolean }> {
    const conv = await this.load(workspaceId, conversationId);
    if (isOpenStatus(conv.status) && !conv.closedAt) return { changed: false };
    const wasClosed = isClosedStatus(conv.status) || !!conv.closedAt;
    const now = new Date();
    const res = await this.prisma.conversation.updateMany({
      where: { id: conv.id, workspaceId, status: conv.status },
      data: {
        status: "human",
        statusChangedAt: now,
        openedAt: now,
        openedSource: opts.source,
        closedAt: null,
        closedBySource: null,
        closedById: null,
        closingCategoryId: null,
        closingSummary: null,
        version: { increment: 1 },
        updatedAt: conv.updatedAt,
      },
    });
    if (res.count === 0) return { changed: false };
    await this.record(conv, wasClosed ? "reopened" : "opened", closeActor(opts.source, opts.actorId), {
      source: opts.source,
    });
    this.activity(conv);
    emitTrigger(this.events, workspaceId, "conversation_opened", {
      contact: triggerContact(conv.contact),
      conversation: this.triggerConv(conv),
      source: opts.source,
    });
    return { changed: true };
  }

  async snooze(workspaceId: string, conversationId: string, until: Date, actorId?: string | null): Promise<void> {
    if (!(until instanceof Date) || Number.isNaN(until.getTime())) {
      throw new BadRequestException({ message: "until must be a valid date", code: "snooze.invalid" });
    }
    const now = Date.now();
    if (until.getTime() <= now + 30_000) {
      throw new BadRequestException({ message: "until must be in the future", code: "snooze.past" });
    }
    if (until.getTime() > now + 366 * 24 * 3600_000) {
      throw new BadRequestException({ message: "until must be within a year", code: "snooze.too_far" });
    }
    const conv = await this.load(workspaceId, conversationId);
    if (!isOpenStatus(conv.status)) {
      throw new BadRequestException({ message: "Only an open conversation can be snoozed", code: "snooze.not_open" });
    }
    await this.prisma.conversation.updateMany({
      where: { id: conv.id, workspaceId },
      data: { snoozedUntil: until, version: { increment: 1 }, updatedAt: conv.updatedAt },
    });
    await this.record(conv, "snoozed", actorId ? { type: "user", id: actorId } : { type: "system" }, {
      until: until.toISOString(),
    });
    this.activity(conv);
  }

  /**
   * Clears a snooze. `dueBefore` (the sweep) claims only a snooze that is due
   * at that instant, so two ticks never both record the event.
   */
  async unsnooze(
    workspaceId: string,
    conversationId: string,
    opts: { reason: "user" | "timer" | "inbound"; actorId?: string | null; dueBefore?: Date },
  ): Promise<{ changed: boolean }> {
    const conv = await this.load(workspaceId, conversationId);
    const res = await this.prisma.conversation.updateMany({
      where: {
        id: conv.id,
        workspaceId,
        snoozedUntil: opts.dueBefore ? { lte: opts.dueBefore } : { not: null },
      },
      data: { snoozedUntil: null, version: { increment: 1 }, updatedAt: conv.updatedAt },
    });
    if (res.count === 0) return { changed: false };
    await this.record(
      conv,
      "unsnoozed",
      opts.reason === "user" ? { type: "user", id: opts.actorId ?? null } : { type: "system" },
      { reason: opts.reason },
    );
    this.activity(conv);
    return { changed: true };
  }

  async onInbound(
    workspaceId: string,
    conversationId: string,
    opts: { created: boolean; source?: OpenSource; messageId?: string | null; firstMessage?: string | null },
  ): Promise<{ blocked: boolean }> {
    let conv: LoadedConv | null;
    try {
      conv = await this.prisma.conversation.findFirst({ where: { id: conversationId, workspaceId }, select: CONV_SELECT });
    } catch (e) {
      this.log.warn(`onInbound load failed conv=${conversationId}: ${(e as Error).message}`);
      return { blocked: false };
    }
    if (!conv) return { blocked: false };
    const blocked = await this.isBlocked(workspaceId, conv);
    const now = new Date();
    const data: Prisma.ConversationUncheckedUpdateManyInput = { lastIncomingAt: now };
    const where: Prisma.ConversationWhereInput = { id: conv.id, workspaceId };
    let opened: { type: "opened" | "reopened"; source: OpenSource } | null = null;

    if (opts.created) {
      const source: OpenSource = conv.adSourceId ? "ad" : (opts.source ?? "contact");
      data.openedAt = now;
      data.openedSource = source;
      opened = { type: "opened", source };
    } else if (conv.closedAt && (isOpenStatus(conv.status) || isClosedStatus(conv.status))) {
      // The DB trigger (conversation_reopen_on_inbound) already flipped a
      // closed thread back to "human" when the message row was written. A
      // still-closed status means the trigger judged the message older than
      // the close (history backfill): not a reopen.
      if (isOpenStatus(conv.status)) {
        Object.assign(data, {
          openedAt: now,
          openedSource: "contact",
          closedAt: null,
          closedBySource: null,
          closedById: null,
          closingCategoryId: null,
          closingSummary: null,
        });
        where.closedAt = conv.closedAt; // claim: one reopen per close
        opened = { type: "reopened", source: "contact" };
      }
    }
    const wasSnoozed = !!conv.snoozedUntil;
    if (wasSnoozed) data.snoozedUntil = null;

    let count = 1;
    try {
      count = (await this.prisma.conversation.updateMany({ where, data })).count;
    } catch (e) {
      this.log.warn(`onInbound write failed conv=${conv.id}: ${(e as Error).message}`);
      return { blocked };
    }
    if (count === 0) return { blocked };

    if (wasSnoozed) await this.record(conv, "unsnoozed", { type: "contact" }, { reason: "inbound" });
    if (opened) {
      await this.record(conv, opened.type, { type: "contact" }, {
        source: opened.source,
        ...(opts.messageId ? { messageId: opts.messageId } : {}),
      });
      if (!blocked) {
        emitTrigger(this.events, workspaceId, "conversation_opened", {
          contact: triggerContact(conv.contact),
          conversation: this.triggerConv(conv),
          source: opened.source,
          ...(opts.firstMessage ? { firstMessage: opts.firstMessage } : {}),
        });
      }
    }
    return { blocked };
  }

  /** Lifecycle owns "blocked" (LIFECYCLE_SERVICE.isBlocked); the loaded blockedAt is the fallback. */
  private async isBlocked(workspaceId: string, conv: LoadedConv): Promise<boolean> {
    if (conv.contact.blockedAt) return true;
    if (!this.lifecycle) return false;
    try {
      return await this.lifecycle.isBlocked(workspaceId, conv.contactId);
    } catch (e) {
      this.log.warn(`isBlocked failed contact=${conv.contactId}: ${(e as Error).message}`);
      return false;
    }
  }

  async onStaffOutbound(workspaceId: string, conversationId: string, _opts: { userId?: string | null } = {}): Promise<void> {
    try {
      await this.prisma.conversation.updateMany({
        where: { id: conversationId, workspaceId },
        data: { lastHumanReplyAt: new Date() },
      });
    } catch (e) {
      this.log.warn(`onStaffOutbound failed conv=${conversationId}: ${(e as Error).message}`);
    }
  }

  // ── sweeps (called by ConversationStateScheduler) ─────────────────────

  /** Clears every snooze due at `now`. Returns how many were cleared here. */
  async sweepSnoozes(now = new Date()): Promise<number> {
    const due = await this.prisma.conversation.findMany({
      where: { snoozedUntil: { lte: now } },
      select: { id: true, workspaceId: true },
      take: 500,
    });
    let n = 0;
    for (const c of due) {
      try {
        if ((await this.unsnooze(c.workspaceId, c.id, { reason: "timer", dueBefore: now })).changed) n++;
      } catch (e) {
        this.log.warn(`unsnooze sweep failed conv=${c.id}: ${(e as Error).message}`);
      }
    }
    return n;
  }

  /**
   * Auto-close: in a workspace with `autoCloseMinutes`, an open, unsnoozed
   * conversation whose last staff reply is older than the window, with no
   * customer message since, and not being handled by the AI agent, closes
   * with source `auto_close`. The close write re-checks the same conditions
   * (claim), so concurrent ticks close it once.
   */
  async sweepAutoClose(now = new Date()): Promise<number> {
    const workspaces = await this.prisma.workspace.findMany({
      where: { autoCloseMinutes: { not: null } },
      select: { id: true, autoCloseMinutes: true },
    });
    let n = 0;
    for (const ws of workspaces) {
      const minutes = ws.autoCloseMinutes;
      if (!minutes || minutes <= 0) continue;
      const cutoff = new Date(now.getTime() - minutes * 60_000);
      let rows: Array<{ id: string; lastHumanReplyAt: Date | null; lastIncomingAt: Date | null }>;
      try {
        rows = await this.prisma.conversation.findMany({
          where: {
            workspaceId: ws.id,
            status: { in: [...OPEN_STATUSES] },
            snoozedUntil: null,
            lastHumanReplyAt: { not: null, lte: cutoff },
            NOT: { aiEnabled: true, aiPausedAt: null },
          },
          select: { id: true, lastHumanReplyAt: true, lastIncomingAt: true },
          take: 200,
        });
      } catch (e) {
        this.log.warn(`auto-close scan failed ws=${ws.id}: ${(e as Error).message}`);
        continue;
      }
      for (const c of rows) {
        if (!autoCloseEligible(c, cutoff)) continue;
        try {
          const res = await this.closeConversation(ws.id, c.id, {
            source: "auto_close",
            guard: {
              status: { in: [...OPEN_STATUSES] },
              snoozedUntil: null,
              lastHumanReplyAt: c.lastHumanReplyAt,
              NOT: { aiEnabled: true, aiPausedAt: null },
            },
          });
          if (res.changed) n++;
        } catch (e) {
          this.log.warn(`auto-close failed conv=${c.id}: ${(e as Error).message}`);
        }
      }
    }
    return n;
  }
}

/** The JS half of the auto-close condition (Prisma cannot compare two columns portably). */
export function autoCloseEligible(
  c: { lastHumanReplyAt: Date | null; lastIncomingAt: Date | null },
  cutoff: Date,
): boolean {
  if (!c.lastHumanReplyAt || c.lastHumanReplyAt > cutoff) return false;
  return !c.lastIncomingAt || c.lastIncomingAt <= c.lastHumanReplyAt;
}

export { CLOSED_STATUSES, OPEN_STATUSES };
