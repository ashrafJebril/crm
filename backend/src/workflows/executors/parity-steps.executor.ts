import { Inject, Injectable, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { excerptOf, parseMentions, renderMentions } from "../../notes/mentions";
import { canOpenRecord } from "../../notifications/record-access";
import { NotificationsService } from "../../notifications/notifications.service";
import {
  ASSIGNMENT_SERVICE,
  CAPI_SERVICE,
  CONVERSATION_STATE,
  LIFECYCLE_SERVICE,
  ORDERS_SERVICE,
  type AssignmentServiceContract,
  type AssignTarget,
  type CapiServiceContract,
  type ConversationStateContract,
  type LifecycleServiceContract,
  type OrdersServiceContract,
} from "../../parity/parity-contracts";
import { PermissionService } from "../../permissions/permission.service";
import { PrismaService } from "../../prisma/prisma.service";
import {
  AddCommentConfig,
  AssignConfig,
  CloseConversationConfig,
  CreateOrderConfig,
  SendCapiEventConfig,
  TriggerWorkflowConfig,
  UpdateLifecycleConfig,
} from "../workflow-steps";
import { resolveVariables } from "../workflow-variables";
import { runContactId, runConversationIdOf, StepOutcome, StepRun } from "./step-outcome";

/** Max nesting of trigger_workflow (A → B → C …) per chain. */
export const MAX_TRIGGER_DEPTH = 5;

/** The dispatcher surface trigger_workflow needs (resolved lazily: no DI cycle). */
export interface ManualStarter {
  startManualRun(
    workflow: { id: string; workspaceId: string; steps: unknown; systemKey?: string | null; settings?: unknown; name?: string },
    input: { contactId: string; conversationId?: string | null; stepId?: string | null; triggeredBy: { type: "workflow" | "ai" | "user" | "api"; id: string | null; runId?: string }; depth?: number },
  ): Promise<{ id: string } | null>;
}
export const MANUAL_STARTER = Symbol("workflows.ManualStarter");

function missing(name: string): never {
  throw new Error(`${name} is not available in this workspace yet`);
}

function parseAmount(raw: string | undefined, label: string): number | null {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const ascii = String(raw)
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[,\s]/g, "");
  const n = Number(ascii);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${label} "${raw}" is not a valid amount`);
  return Math.round(n * 1000) / 1000;
}

/**
 * respond.io parity steps that act through other workstreams' services
 * (assignment, conversation state, lifecycle, CAPI, orders) or write
 * directly (comments). A step whose service is absent fails with a clear
 * error (failure lane when the step has one, else the run fails).
 */
@Injectable()
export class ParityStepExecutors {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(ASSIGNMENT_SERVICE) private readonly assignment?: AssignmentServiceContract,
    @Optional() @Inject(CONVERSATION_STATE) private readonly state?: ConversationStateContract,
    @Optional() @Inject(LIFECYCLE_SERVICE) private readonly lifecycle?: LifecycleServiceContract,
    @Optional() @Inject(CAPI_SERVICE) private readonly capi?: CapiServiceContract,
    @Optional() @Inject(ORDERS_SERVICE) private readonly orders?: OrdersServiceContract,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly perm?: PermissionService,
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() @Inject(MANUAL_STARTER) private starter?: ManualStarter,
  ) {}

  private actor(run: StepRun) {
    return { type: "workflow" as const, id: run.workflowId };
  }

  private requireConversation(run: StepRun, step: string): string {
    const id = runConversationIdOf(run);
    if (!id) throw new Error(`${step} needs a conversation: this run has none`);
    return id;
  }

  private requireContact(run: StepRun, step: string): string {
    const id = runContactId(run);
    if (!id) throw new Error(`${step} needs a contact: this run has none`);
    return id;
  }

  /** The run's conversation, else the contact's last interacted one. */
  async conversationFor(run: StepRun): Promise<string | null> {
    const own = runConversationIdOf(run);
    if (own) return own;
    const contactId = runContactId(run);
    if (!contactId) return null;
    const latest = await this.prisma.conversation.findFirst({
      where: { workspaceId: run.workspaceId, contactId },
      orderBy: { updatedAt: "desc" },
      select: { id: true },
    });
    return latest?.id ?? null;
  }

  async assign(run: StepRun, config: AssignConfig): Promise<StepOutcome> {
    if (!this.assignment) missing("Assignment");
    const conversationId = (await this.conversationFor(run)) ?? this.requireConversation(run, "Assign");
    let target: AssignTarget;
    switch (config.target) {
      case "user":
        if (!config.userId) throw new Error("Assign: pick a user");
        target = { type: "user", userId: config.userId };
        break;
      case "team":
        if (!config.teamId) throw new Error("Assign: pick a team");
        target = { type: "team", teamId: config.teamId, mode: config.mode, onlineOnly: config.onlineOnly };
        break;
      case "workspace":
        target = { type: "workspace", mode: config.mode === "manual" ? undefined : config.mode, onlineOnly: config.onlineOnly };
        break;
      case "ai":
        target = { type: "ai" };
        break;
      default:
        target = { type: "unassign" };
    }
    const res = await this.assignment.assign(run.workspaceId, conversationId, target, this.actor(run));
    const qualified = res.assigned || config.target === "unassign";
    return { output: { ...res, conversationId }, failed: !qualified };
  }

  async openConversation(run: StepRun): Promise<StepOutcome> {
    if (!this.state) missing("Conversation open/close");
    const conversationId = (await this.conversationFor(run)) ?? this.requireConversation(run, "Open conversation");
    await this.state.open(run.workspaceId, conversationId, { source: "workflow", actorId: run.workflowId });
    return { output: { ok: true, conversationId } };
  }

  async closeConversation(run: StepRun, config: CloseConversationConfig): Promise<StepOutcome> {
    if (!this.state) missing("Conversation open/close");
    const conversationId = (await this.conversationFor(run)) ?? this.requireConversation(run, "Close conversation");
    const summary = config.summary ? resolveVariables(config.summary, run.context).trim() || null : null;
    await this.state.close(run.workspaceId, conversationId, {
      source: "workflow",
      actorId: run.workflowId,
      categoryName: config.categoryName?.trim() || null,
      summary,
    });
    return { output: { ok: true, conversationId, categoryName: config.categoryName ?? null } };
  }

  /**
   * An internal note on the contact (on its conversation when there is
   * one), written like NotesService.create: mention tokens parsed, only
   * workspace members kept, and members who can open the record notified.
   */
  async addComment(run: StepRun, config: AddCommentConfig): Promise<StepOutcome> {
    const contactId = this.requireContact(run, "Add comment");
    const conversationId = await this.conversationFor(run);
    const body = resolveVariables(config.text, run.context).trim();
    if (!body) throw new Error("Add comment: the comment is empty");
    const wanted = [...new Set([...parseMentions(body), ...(config.mentions ?? [])])];
    const members = wanted.length
      ? await this.prisma.workspaceMember.findMany({ where: { workspaceId: run.workspaceId, userId: { in: wanted } }, select: { userId: true } })
      : [];
    const memberIds = wanted.filter((id) => members.some((m) => m.userId === id));
    const note = await this.prisma.note.create({
      data: {
        workspaceId: run.workspaceId,
        contactId,
        conversationId,
        ticketId: null,
        body,
        authorUserId: null,
        parentId: null,
        mentions: memberIds,
      },
    });
    let notified = 0;
    if (memberIds.length && this.notifications) {
      const kind = conversationId ? ("conversation" as const) : ("contact" as const);
      const recordId = conversationId ?? contactId;
      const toNotify: string[] = [];
      for (const id of memberIds) {
        if (await canOpenRecord(this.prisma, run.workspaceId, id, kind, recordId, this.perm)) toNotify.push(id);
      }
      if (toNotify.length) {
        notified = await this.notifications.notify(run.workspaceId, toNotify, {
          type: "mention",
          title: "mention.note",
          body: JSON.stringify({ excerpt: excerptOf(renderMentions(body)), actorName: "Workflow" }),
          recordKind: kind,
          recordId,
        });
      }
    }
    return { output: { ok: true, noteId: note.id, mentions: memberIds, notified } };
  }

  async triggerWorkflow(run: StepRun, config: TriggerWorkflowConfig): Promise<StepOutcome> {
    const target = await this.prisma.workflow.findFirst({ where: { id: config.workflowId, workspaceId: run.workspaceId } });
    if (!target) throw new Error("Trigger workflow: the target workflow no longer exists");
    if (target.status !== "active") throw new Error(`Trigger workflow: "${target.name}" is not published`);
    if (target.triggerType !== "manual") throw new Error(`Trigger workflow: "${target.name}" must use the Manual trigger`);
    if (target.id === run.workflowId) throw new Error("Trigger workflow: a workflow can't trigger itself");
    const contactId = this.requireContact(run, "Trigger workflow");
    const depth = Number((run.context.trigger as { depth?: unknown }).depth ?? 0) + 1;
    if (depth > MAX_TRIGGER_DEPTH) throw new Error(`Trigger workflow: chains are limited to ${MAX_TRIGGER_DEPTH} workflows`);
    const starter = this.starter ?? this.resolveStarter();
    const started = await starter.startManualRun(target, {
      contactId,
      conversationId: runConversationIdOf(run),
      stepId: config.stepId || null,
      triggeredBy: { type: "workflow", id: run.workflowId, runId: run.id },
      depth,
    });
    return { output: { ok: !!started, workflowId: target.id, runId: started?.id ?? null, skipped: !started }, failed: !started };
  }

  private resolveStarter(): ManualStarter {
    if (!this.moduleRef) missing("Trigger workflow");
    // Lazy: WorkflowDispatchService depends on the runner, which depends on us.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { WorkflowDispatchService } = require("../workflow-dispatch.service") as typeof import("../workflow-dispatch.service");
    this.starter = this.moduleRef.get(WorkflowDispatchService, { strict: false }) as unknown as ManualStarter;
    return this.starter;
  }

  async updateLifecycle(run: StepRun, config: UpdateLifecycleConfig): Promise<StepOutcome> {
    if (!this.lifecycle) missing("Lifecycle stages");
    const contactId = this.requireContact(run, "Update lifecycle");
    const key = config.key === null ? null : resolveVariables(config.key, run.context).trim() || null;
    const res = await this.lifecycle.setContactLifecycle(run.workspaceId, contactId, key, this.actor(run), {
      conversationId: runConversationIdOf(run),
    });
    return { output: { ...res } };
  }

  async sendCapiEvent(run: StepRun, config: SendCapiEventConfig): Promise<StepOutcome> {
    if (!this.capi) missing("Meta Conversions API");
    const contactId = this.requireContact(run, "Send CAPI event");
    const value = parseAmount(config.value ? resolveVariables(config.value, run.context) : undefined, "Value");
    if (config.eventName === "Purchase" && value === null) throw new Error("Send CAPI event: Purchase needs a value");
    const res = await this.capi.enqueue(run.workspaceId, {
      eventName: config.eventName,
      contactId,
      conversationId: runConversationIdOf(run),
      value,
      currency: config.currency?.trim() || null,
      // One event per run+step: a resumed run never queues it twice.
      eventId: `wf_${run.id}_${config.eventName}`,
    });
    if (!res) return { output: { ok: false, skipped: true, reason: "capi_disabled_or_no_meta_identity" }, failed: true };
    return { output: { ok: true, ...res } };
  }

  async createOrder(run: StepRun, config: CreateOrderConfig): Promise<StepOutcome> {
    if (!this.orders) missing("Orders");
    const contactId = this.requireContact(run, "Create order");
    const value = parseAmount(resolveVariables(config.value, run.context), "Order value");
    if (value === null) throw new Error("Create order: the value is empty");
    const res = await this.orders.create(
      run.workspaceId,
      {
        contactId,
        conversationId: runConversationIdOf(run),
        value,
        currency: config.currency?.trim() || null,
        note: config.note ? resolveVariables(config.note, run.context) : null,
      },
      this.actor(run),
    );
    return { output: { ok: true, orderId: res.id, publicId: res.publicId, value }, vars: { order_id: res.publicId } };
  }
}
