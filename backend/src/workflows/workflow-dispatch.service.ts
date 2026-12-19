import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { Prisma } from "@prisma/client";
import { PaymentLockService } from "../billing/payment-lock.service";
import { ConversationEventsService } from "../conversation-events/conversation-events.service";
import { LIFECYCLE_SERVICE, type LifecycleServiceContract } from "../parity/parity-contracts";
import { PrismaService } from "../prisma/prisma.service";
import type { ManualStarter } from "./executors/parity-steps.executor";
import { evaluateGroup } from "./workflow-branch";
import { WORKFLOW_TRIGGER_EVENT, WorkflowTriggerEvent } from "./workflow-events";
import { WorkflowFactsService } from "./workflow-facts.service";
import { ACTIVE_RUN_STATUSES, cancelRuns, recordRunEvent } from "./workflow-run-end";
import { WorkflowRunnerService } from "./workflow-runner.service";
import { initialCursor, StepGraph, StoredCursor } from "./workflow-steps";
import {
  deriveRunSubjects,
  exitConditionsOf,
  mapWebhookVariables,
  matchesTriggerConfig,
  readBodyPath,
  readSettings,
  RunSubjects,
  WebhookIdentifier,
} from "./workflow-trigger-match";

interface DispatchableWorkflow {
  id: string;
  workspaceId: string;
  steps: unknown;
  /** SP-24: set on a system (lifecycle) workflow. */
  systemKey?: string | null;
  /** Parity: {allowManualStop, oncePerContact, exitConditions}. */
  settings?: unknown;
  name?: string;
  triggerConfig?: unknown;
}

export interface StartOptions {
  /** Initial run variables ({{vars.x}}). */
  vars?: Record<string, unknown>;
  /** Start at this step instead of the entry (trigger_workflow). */
  stepId?: string | null;
}

/** Why a triggered run was not started (for logs / API answers). */
export type SkipReason = "locked" | "blocked" | "already_running" | "once_per_contact" | "duplicate_occurrence";

/** SP-24: what a lifecycle occurrence is about (from the trigger payload). */
export function occurrenceOf(payload: Record<string, unknown>): { entityKind: string; entityId: string; occurrenceKey: string } | null {
  const occurrenceKey = typeof payload.occurrenceKey === "string" ? payload.occurrenceKey : null;
  if (!occurrenceKey) return null;
  const appt = payload.appointment as { id?: string } | undefined;
  const ticket = payload.ticket as { id?: string } | undefined;
  if (appt?.id) return { entityKind: "appointment", entityId: appt.id, occurrenceKey };
  if (ticket?.id) return { entityKind: "ticket", entityId: ticket.id, occurrenceKey };
  return null;
}

@Injectable()
export class WorkflowDispatchService implements ManualStarter {
  private readonly log = new Logger(WorkflowDispatchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: WorkflowRunnerService,
    private readonly paymentLock: PaymentLockService,
    @Optional() private readonly facts?: WorkflowFactsService,
    @Optional() private readonly events?: ConversationEventsService,
    @Optional() @Inject(LIFECYCLE_SERVICE) private readonly lifecycle?: LifecycleServiceContract,
  ) {}

  @OnEvent(WORKFLOW_TRIGGER_EVENT)
  async handleTrigger(evt: WorkflowTriggerEvent): Promise<void> {
    try {
      const subjects = deriveRunSubjects(evt.payload);
      // 1. Exit conditions of the contact's active runs (respond.io evaluates them on every event).
      if (subjects.contactId) await this.applyExitConditions(evt.workspaceId, subjects, evt.payload);
      // 2. A reply to a parked ask_question resumes that run.
      if (evt.triggerType === "message_received" && subjects.conversationId) {
        await this.resumeWaitingQuestions(evt.workspaceId, subjects.conversationId, evt.payload);
      }
      // 3. New runs.
      const workflows = await this.prisma.workflow.findMany({
        where: { workspaceId: evt.workspaceId, triggerType: evt.triggerType, status: "active" },
      });
      // SP-24: one pipeline-kind lookup per event, shared by its workflows.
      let kind: Promise<string | null> | null = null;
      const pipelineKind = () => (kind ??= this.pipelineKindOf(evt.workspaceId, evt.payload));
      for (const wf of workflows) {
        if (!matchesTriggerConfig(wf, evt.payload)) continue;
        const wantKind = (wf.triggerConfig as { pipelineKind?: unknown } | null)?.pipelineKind;
        if (typeof wantKind === "string" && wantKind && (await pipelineKind()) !== wantKind) continue;
        try {
          await this.startTriggeredRun(wf, evt.payload);
        } catch (e) {
          // One workflow failing (or a lock lookup failing closed) never blocks the others.
          this.log.warn(`workflow ${wf.id} not started for trigger=${evt.triggerType}: ${(e as Error).message}`);
        }
      }
    } catch (e) {
      this.log.warn(`workflow dispatch failed trigger=${evt.triggerType} ws=${evt.workspaceId}: ${(e as Error).message}`);
    }
  }

  /**
   * Start a run for a real trigger (event, webhook, manual). A locked
   * workspace gets no run at all (null), so nothing parks to send on unlock;
   * a failed lock lookup rejects (fail closed). Then the contact gates: a
   * blocked contact never enters; a user workflow is not re-entered while
   * the contact is inside it and, with oncePerContact, never re-entered.
   */
  async startTriggeredRun(
    workflow: DispatchableWorkflow,
    triggerPayload: Record<string, unknown>,
    opts: StartOptions = {},
  ): Promise<{ id: string } | null> {
    if (await this.paymentLock.isLocked(workflow.workspaceId)) return null;
    const subjects = deriveRunSubjects(triggerPayload);
    const skip = await this.gate(workflow, subjects);
    if (skip) {
      this.log.debug?.(`workflow ${workflow.id} skipped for contact ${subjects.contactId}: ${skip}`);
      return null;
    }
    // SP-24: a system workflow runs at most once per occurrence (a replayed
    // event, two app instances, overlapping scheduler ticks). The claim is
    // kept whatever the run does (ruling 7).
    const occ = workflow.systemKey ? occurrenceOf(triggerPayload) : null;
    if (occ) {
      const { count } = await this.prisma.lifecycleDelivery.createMany({
        data: [{ workspaceId: workflow.workspaceId, workflowId: workflow.id, ...occ }],
        skipDuplicates: true,
      });
      if (count === 0) return null;
    }
    const run = await this.startRun(workflow, triggerPayload, false, opts);
    if (occ) {
      await this.prisma.lifecycleDelivery
        .updateMany({
          where: { workflowId: workflow.id, entityId: occ.entityId, occurrenceKey: occ.occurrenceKey },
          data: { runId: run.id },
        })
        .catch(() => undefined);
    }
    return run;
  }

  /** The reason a contact may not enter this workflow now, or null. */
  async gate(workflow: DispatchableWorkflow, subjects: RunSubjects): Promise<SkipReason | null> {
    const contactId = subjects.contactId;
    if (!contactId) return null;
    if (await this.isBlocked(workflow.workspaceId, contactId)) return "blocked";
    if (workflow.systemKey) return null; // lifecycle workflows keep their occurrence claim instead
    const active = await this.prisma.workflowRun.findFirst({
      where: { workflowId: workflow.id, contactId, isTest: false, status: { in: ACTIVE_RUN_STATUSES } },
      select: { id: true },
    });
    if (active) return "already_running";
    if (readSettings(workflow.settings).oncePerContact) {
      const ever = await this.prisma.workflowRun.findFirst({ where: { workflowId: workflow.id, contactId, isTest: false }, select: { id: true } });
      if (ever) return "once_per_contact";
    }
    return null;
  }

  private async isBlocked(workspaceId: string, contactId: string): Promise<boolean> {
    try {
      if (this.lifecycle) return await this.lifecycle.isBlocked(workspaceId, contactId);
      const c = await this.prisma.contact.findFirst({ where: { id: contactId, workspaceId }, select: { blockedAt: true } });
      return !!c?.blockedAt;
    } catch {
      return false;
    }
  }

  /** The pipeline kind of a ticket trigger (payload first, else one lookup). */
  private async pipelineKindOf(workspaceId: string, payload: Record<string, unknown>): Promise<string | null> {
    if (typeof payload.pipelineKind === "string") return payload.pipelineKind;
    const pipelineId = (payload.ticket as { pipelineId?: string } | undefined)?.pipelineId;
    if (!pipelineId) return null;
    const p = await this.prisma.pipeline.findFirst({ where: { id: pipelineId, workspaceId }, select: { kind: true } });
    return p?.kind ?? null;
  }

  async startRun(
    workflow: DispatchableWorkflow,
    triggerPayload: Record<string, unknown>,
    isTest: boolean,
    opts: StartOptions = {},
  ): Promise<{ id: string }> {
    const graph = workflow.steps as unknown as StepGraph;
    const subjects = deriveRunSubjects(triggerPayload);
    const cursor: StoredCursor = opts.stepId && graph?.steps?.[opts.stepId] ? { stepId: opts.stepId } : initialCursor(graph);
    const run = await this.prisma.workflowRun.create({
      data: {
        workflowId: workflow.id,
        workspaceId: workflow.workspaceId,
        status: "running",
        context: { trigger: triggerPayload, steps: {}, ...(opts.vars && Object.keys(opts.vars).length ? { vars: opts.vars } : {}) } as unknown as Prisma.InputJsonValue,
        stepsSnapshot: workflow.steps as Prisma.InputJsonValue,
        cursor: cursor as unknown as Prisma.InputJsonValue,
        result: {} as unknown as Prisma.InputJsonValue,
        isTest,
        ...(subjects.contactId ? { contactId: subjects.contactId } : {}),
        ...(subjects.conversationId ? { conversationId: subjects.conversationId } : {}),
      },
    });
    await recordRunEvent(
      this.events,
      { workspaceId: workflow.workspaceId, workflowId: workflow.id, conversationId: subjects.conversationId, contactId: subjects.contactId, isTest },
      "workflow_started",
      { workflowName: workflow.name ?? null },
    );
    await this.runner.run(run.id);
    return run;
  }

  /**
   * Manual trigger: started by trigger_workflow, the API or the AI — only a
   * workflow whose trigger is `manual`. Same gates as any triggered run.
   */
  async startManualRun(
    workflow: DispatchableWorkflow,
    input: {
      contactId: string;
      conversationId?: string | null;
      stepId?: string | null;
      triggeredBy: { type: "workflow" | "ai" | "user" | "api"; id: string | null; runId?: string };
      depth?: number;
    },
  ): Promise<{ id: string } | null> {
    const contact = await this.prisma.contact.findFirst({
      where: { id: input.contactId, workspaceId: workflow.workspaceId },
      select: { id: true, name: true, phone: true, email: true, lifecycle: true },
    });
    if (!contact) throw new Error("Contact not found");
    const conversation = input.conversationId
      ? await this.prisma.conversation.findFirst({ where: { id: input.conversationId, workspaceId: workflow.workspaceId }, select: { id: true, channel: true } })
      : null;
    const payload: Record<string, unknown> = {
      workflowId: workflow.id,
      contact,
      ...(conversation ? { conversation } : {}),
      triggeredBy: input.triggeredBy,
      depth: input.depth ?? 0,
    };
    return this.startTriggeredRun(workflow, payload, { stepId: input.stepId ?? null });
  }

  /**
   * Incoming webhook: optional contact lookup by JSON path
   * (`triggerConfig.identifier: {type: id|email|phone, path}`) — when it is
   * configured and no contact matches, nothing runs — and up to 10 variable
   * mappings (path → {{vars.x}}).
   */
  async startWebhookRun(workflow: DispatchableWorkflow, body: Record<string, unknown>): Promise<{ id: string } | null | "no_contact"> {
    const cfg = (workflow.triggerConfig ?? {}) as { identifier?: WebhookIdentifier | null; variables?: unknown };
    const vars = mapWebhookVariables(body, cfg.variables);
    let payload: Record<string, unknown> = body;
    if (cfg.identifier?.path) {
      const contact = await this.findWebhookContact(workflow.workspaceId, cfg.identifier, readBodyPath(body, cfg.identifier.path));
      if (!contact) return "no_contact";
      payload = { ...body, contact };
    }
    return this.startTriggeredRun(workflow, payload, { vars });
  }

  private async findWebhookContact(workspaceId: string, id: WebhookIdentifier, raw: unknown) {
    if (raw === undefined || raw === null || (typeof raw !== "string" && typeof raw !== "number")) return null;
    const value = String(raw).trim();
    if (!value) return null;
    const select = { id: true, name: true, phone: true, email: true, lifecycle: true } as const;
    if (id.type === "id") return this.prisma.contact.findFirst({ where: { id: value, workspaceId }, select });
    if (id.type === "email") return this.prisma.contact.findFirst({ where: { workspaceId, email: { equals: value, mode: "insensitive" } }, select });
    const digits = value.replace(/[^\d]/g, "");
    if (digits.length < 6) return null;
    return this.prisma.contact.findFirst({
      where: { workspaceId, OR: [{ phone: value }, { phone: digits }, { phone: `+${digits}` }] },
      select,
    });
  }

  /** Cancel the contact's active runs whose workflow exit conditions now hold. */
  private async applyExitConditions(workspaceId: string, subjects: RunSubjects, payload: Record<string, unknown>): Promise<void> {
    if (!this.prisma.workflowRun.findMany) return;
    const runs = await this.prisma.workflowRun.findMany({
      where: { workspaceId, contactId: subjects.contactId, isTest: false, status: { in: ACTIVE_RUN_STATUSES } },
      select: { id: true, workflowId: true, conversationId: true, contactId: true, context: true },
    });
    if (!runs?.length) return;
    const wfs = await this.prisma.workflow.findMany({
      where: { id: { in: [...new Set(runs.map((r) => r.workflowId))] }, systemKey: null },
      select: { id: true, settings: true },
    });
    const groups = new Map<string, NonNullable<ReturnType<typeof readSettings>["exitConditions"]>>();
    for (const w of wfs) {
      const s = readSettings(w.settings);
      if (exitConditionsOf(s) && s.exitConditions) groups.set(w.id, s.exitConditions);
    }
    for (const run of runs) {
      const group = groups.get(run.workflowId);
      if (!group) continue;
      const context = { ...((run.context ?? {}) as Record<string, unknown>), event: payload };
      const facts = this.facts
        ? await this.facts.load(workspaceId, { contactId: run.contactId, conversationId: run.conversationId ?? subjects.conversationId }, context, group.conditions)
        : { context, contact: null, conversation: null, lastChannel: null, now: new Date() };
      if (evaluateGroup(group, facts)) {
        await cancelRuns(this.prisma, this.events, { id: run.id }, "exit_condition");
      }
    }
  }

  /** Resume runs parked on an ask_question in this conversation with the reply. */
  private async resumeWaitingQuestions(workspaceId: string, conversationId: string, payload: Record<string, unknown>): Promise<void> {
    if (!this.prisma.workflowRun.findMany) return;
    const waiting = await this.prisma.workflowRun.findMany({
      where: { workspaceId, conversationId, status: "waiting" },
      select: { id: true, cursor: true },
    });
    const message = (payload.message ?? {}) as { id?: string; body?: string | null };
    for (const run of waiting ?? []) {
      if ((run.cursor as unknown as StoredCursor | null)?.awaiting !== "reply") continue;
      const claimed = await this.prisma.workflowRun.updateMany({ where: { id: run.id, status: "waiting" }, data: { status: "running" } });
      if (claimed.count === 0) continue;
      try {
        await this.runner.run(run.id, { reply: { text: message.body ?? "", messageId: message.id ?? null } });
      } catch (e) {
        this.log.warn(`resuming question run ${run.id} failed: ${(e as Error).message}`);
      }
    }
  }
}
