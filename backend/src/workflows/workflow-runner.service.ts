import { Injectable, Logger, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PaymentLockService } from "../billing/payment-lock.service";
import { ConversationEventsService } from "../conversation-events/conversation-events.service";
import { PrismaService } from "../prisma/prisma.service";
import { AskAgentExecutor } from "./executors/ask-agent.executor";
import { questionText, validateAnswer } from "./executors/ask-question";
import { executeDateTime } from "./executors/date-time";
import { HttpRequestExecutor } from "./executors/http-request.executor";
import { NotifyStaffExecutor } from "./executors/notify-staff.executor";
import { ParityStepExecutors } from "./executors/parity-steps.executor";
import { SendWhatsappExecutor } from "./executors/send-whatsapp.executor";
import { SendWhatsappTemplateExecutor } from "./executors/send-whatsapp-template.executor";
import { runContactId, runConversationIdOf, StepOutcome, StepRun } from "./executors/step-outcome";
import { UpdateDataExecutor } from "./executors/update-data.executor";
import { WorkflowMessageSender } from "./executors/workflow-message-sender";
import { BranchCondition, BranchFacts, pickBranch } from "./workflow-branch";
import { evaluateCondition, interpretYesNo } from "./workflow-condition";
import { WorkflowFactsService } from "./workflow-facts.service";
import { EndReason, recordRunEvent, RUN_LIFETIME_MS } from "./workflow-run-end";
import { AskQuestionStep, delayMs, hasFailureLane, Step, StepGraph, StoredCursor } from "./workflow-steps";
import { resolveVariables, RunContext } from "./workflow-variables";

export const OPTED_OUT_REASON = "contact opted out of marketing";
/** SP-24: the recorded skip reasons of a system (lifecycle) workflow run. */
export const SYSTEM_OPTED_OUT_REASON = "opted_out";
export const WORKFLOW_INACTIVE_REASON = "workflow_inactive";
/** Loop protection: step executions per run() call (a jump loop without waits). */
export const MAX_STEP_EXECUTIONS = 500;

const SEND_STEPS: ReadonlyArray<Step["type"]> = ["send_whatsapp", "send_whatsapp_template", "ask_question"];

export interface RunReply {
  text: string | null;
  messageId?: string | null;
}

interface WorkflowInfo {
  name: string | null;
  status: string;
  systemKey: string | null;
}

@Injectable()
export class WorkflowRunnerService {
  private readonly log = new Logger(WorkflowRunnerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sendWhatsapp: SendWhatsappExecutor,
    private readonly askAgent: AskAgentExecutor,
    private readonly updateData: UpdateDataExecutor,
    private readonly paymentLock: PaymentLockService,
    private readonly sendWhatsappTemplate: SendWhatsappTemplateExecutor,
    @Optional() private readonly notifyStaff?: NotifyStaffExecutor,
    // respond.io parity (all optional so older wiring and specs keep working).
    @Optional() private readonly parity?: ParityStepExecutors,
    @Optional() private readonly http?: HttpRequestExecutor,
    @Optional() private readonly facts?: WorkflowFactsService,
    @Optional() private readonly events?: ConversationEventsService,
    @Optional() private readonly sender?: WorkflowMessageSender,
  ) {}

  /** The run's workflow (name, status, systemKey), or null when unknown. */
  private async workflowInfo(workflowId: string | undefined): Promise<WorkflowInfo | null> {
    if (!workflowId) return null;
    try {
      const wf = await this.prisma.workflow?.findUnique({ where: { id: workflowId }, select: { name: true, status: true, systemKey: true } });
      return wf ? { name: wf.name ?? null, status: wf.status, systemKey: wf.systemKey ?? null } : null;
    } catch {
      return null;
    }
  }

  /**
   * Execute a run from its cursor until it ends or parks (delay, question,
   * payment lock). `opts.reply` resumes a run parked on an ask_question with
   * the contact's reply; a parked question resumed without one timed out.
   */
  async run(runId: string, opts: { reply?: RunReply } = {}): Promise<void> {
    const run = await this.prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    if (run.status && run.status !== "running" && run.status !== "waiting") return; // cancelled / finished meanwhile
    const graph = run.stepsSnapshot as unknown as StepGraph;
    const stored = (run.context ?? {}) as unknown as RunContext;
    let context: RunContext = {
      ...stored,
      trigger: stored.trigger ?? {},
      steps: stored.steps ?? {},
      vars: { ...(stored.vars ?? {}) },
      meta: { jumps: { ...(stored.meta?.jumps ?? {}) } },
    };
    const result: Record<string, unknown> = { ...(run.result as Record<string, unknown>) };
    const cursor = (run.cursor ?? { stepId: null }) as unknown as StoredCursor;
    let currentId = cursor.stepId;
    const workflowId = (run as { workflowId?: string }).workflowId;
    const wf = await this.workflowInfo(workflowId);
    const isSystem = !!wf?.systemKey;
    const r = run as unknown as { contactId?: string | null; conversationId?: string | null; isTest?: boolean; startedAt?: Date };
    let conversationId = r.conversationId ?? null;
    const stepRun = (): StepRun => ({
      id: runId,
      workspaceId: run.workspaceId,
      workflowId: workflowId ?? "",
      contactId: r.contactId ?? null,
      conversationId,
      context,
      isTest: !!r.isTest,
    });
    let endReason: EndReason = "completed";

    const persist = (data: Record<string, unknown>) =>
      this.prisma.workflowRun.update({
        where: { id: runId },
        data: {
          ...data,
          context: context as unknown as Prisma.InputJsonValue,
          result: result as unknown as Prisma.InputJsonValue,
        },
      });
    const finish = async (status: "completed" | "failed" | "cancelled", reason: EndReason, error?: string) => {
      await persist({ status, completedAt: new Date(), endReason: reason, ...(error !== undefined ? { error } : {}) });
      await recordRunEvent(
        this.events,
        { workspaceId: run.workspaceId, workflowId: workflowId ?? "", conversationId, contactId: r.contactId, isTest: r.isTest },
        "workflow_ended",
        { workflowName: wf?.name, endReason: reason },
      );
    };
    const record = (stepId: string, output: Record<string, unknown>) => {
      result[stepId] = output;
      context = { ...context, steps: { ...context.steps, [stepId]: output } };
    };

    try {
      // Runs live at most 7 days (a wait or a question can't extend that).
      if (r.startedAt instanceof Date && Date.now() - r.startedAt.getTime() > RUN_LIFETIME_MS) {
        await finish("cancelled", "lifetime_cap");
        return;
      }
      // A user workflow stopped/unpublished while this run waited ends it.
      if (wf && !isSystem && !r.isTest && wf.status !== "active" && Object.keys(result).length > 0) {
        await finish("cancelled", wf.status === "stopped" ? "stopped" : "deactivated");
        return;
      }

      // Resume a parked question: the reply, or the timeout.
      if (cursor.awaiting === "reply" && currentId) {
        const step = graph.steps[currentId];
        if (step?.type === "ask_question") {
          const next = await this.resumeQuestion(step, opts.reply, stepRun(), context);
          record(step.id, next.output);
          if (next.vars) context = { ...context, vars: { ...context.vars, ...next.vars } };
          currentId = next.to;
          if (!currentId && next.endReason) endReason = next.endReason;
        }
      }

      let executed = 0;
      while (currentId) {
        if (++executed > MAX_STEP_EXECUTIONS) throw new Error(`Loop protection: more than ${MAX_STEP_EXECUTIONS} steps ran without a wait`);
        const step: Step | undefined = graph.steps[currentId];
        if (!step) throw new Error(`Workflow run references unknown step id "${currentId}"`);

        if (step.type === "delay") {
          const resumeAt = new Date(Date.now() + delayMs(step.config));
          result[step.id] = { waitUntil: resumeAt.toISOString() };
          await persist({ status: "waiting", cursor: { stepId: step.next ?? null } satisfies StoredCursor, resumeAt });
          return;
        }

        if (step.type === "condition") {
          const passed = evaluateCondition(step.config, context);
          result[step.id] = { passed };
          currentId = (passed ? step.thenNext : step.elseNext) ?? null;
          continue;
        }

        if (step.type === "ai_condition") {
          const { answer } = await this.askAgent.execute(run.workspaceId, step.config, context);
          const passed = interpretYesNo(answer);
          // `answer === null` covers every AskAgentExecutor failure mode; flag it so
          // "the AI was unreachable" is distinguishable from a genuine "no".
          result[step.id] = answer === null ? { passed, aiUnavailable: true } : { passed };
          currentId = (passed ? step.thenNext : step.elseNext) ?? null;
          continue;
        }

        if (step.type === "branch") {
          const branches = step.config.branches ?? [];
          const facts = await this.loadFacts(stepRun(), branches.flatMap((b) => b.conditions));
          const hit = pickBranch(branches, facts);
          record(step.id, { branch: hit?.id ?? "else", label: hit?.label ?? null });
          currentId = (hit ? step.branchNext?.[hit.id] : step.elseNext) ?? null;
          continue;
        }

        if (step.type === "jump_to") {
          const jumps = context.meta?.jumps ?? {};
          const count = jumps[step.id] ?? 0;
          const max = Math.min(Math.max(step.config.maxJumps || 1, 1), 10);
          if (count < max && graph.steps[step.config.stepId]) {
            context = { ...context, meta: { ...context.meta, jumps: { ...jumps, [step.id]: count + 1 } } };
            result[step.id] = { jumped: true, count: count + 1, to: step.config.stepId };
            currentId = step.config.stepId;
          } else {
            // Limit reached: carry on below the jump; the counter resets on the way out.
            context = { ...context, meta: { ...context.meta, jumps: { ...jumps, [step.id]: 0 } } };
            result[step.id] = { jumped: false, count, limitReached: true };
            currentId = step.next ?? null;
          }
          continue;
        }

        if (step.type === "date_time") {
          const outcome = executeDateTime(step.config);
          record(step.id, outcome.output);
          currentId = (outcome.failed ? step.onFailure : step.next) ?? null;
          if (!currentId && outcome.failed) endReason = "failure_branch";
          continue;
        }

        const isSend = SEND_STEPS.includes(step.type);
        // SP-24 gate 6: a system workflow switched off between trigger and
        // send sends nothing (the toggle wins). Checked at every send.
        if (isSystem && (isSend || step.type === "notify_staff")) {
          const now = await this.workflowInfo(workflowId);
          if (!now || now.status !== "active") {
            result[step.id] = { skipped: true, reason: WORKFLOW_INACTIVE_REASON };
            await finish("cancelled", "workflow_inactive");
            return;
          }
        }
        if (isSend && (await this.sendsBlocked(run.workspaceId))) {
          // Park, do not fail: same step, same context, due now. The poller
          // skips it while the workspace is locked and resumes it afterwards.
          await persist({ status: "waiting", cursor: { stepId: step.id } satisfies StoredCursor, resumeAt: new Date() });
          return;
        }

        if (step.type === "send_whatsapp_template" && (await this.contactOptedOut(run.workspaceId, context))) {
          // Templates are marketing sends: honour the contact's opt-out, record
          // why nothing went out, and carry on with the rest of the workflow.
          record(step.id, { skipped: true, reason: isSystem ? SYSTEM_OPTED_OUT_REASON : OPTED_OUT_REASON });
          currentId = step.next ?? null;
          continue;
        }

        if (step.type === "ask_question") {
          let askedIn: string;
          try {
            askedIn = await this.askQuestion(step, stepRun(), context);
          } catch (e) {
            record(step.id, { ok: false, error: (e as Error).message });
            currentId = step.onFailure ?? null;
            if (!currentId) endReason = "failure_branch";
            continue;
          }
          conversationId = askedIn;
          const since = new Date();
          result[step.id] = { asked: true, at: since.toISOString() };
          await persist({
            status: "waiting",
            conversationId,
            cursor: { stepId: step.id, awaiting: "reply", since: since.toISOString() } satisfies StoredCursor,
            resumeAt: new Date(since.getTime() + step.config.timeoutMinutes * 60_000),
          });
          return;
        }

        let outcome: StepOutcome;
        try {
          outcome = await this.executeAction(run.workspaceId, step, context, stepRun());
        } catch (e) {
          if (!hasFailureLane(step)) {
            result[step.id] = { ok: false, error: (e as Error).message };
            throw e;
          }
          outcome = { output: { ok: false, error: (e as Error).message }, failed: true };
        }
        record(step.id, outcome.output);
        if (outcome.vars) context = { ...context, vars: { ...context.vars, ...outcome.vars } };
        if (outcome.failed && hasFailureLane(step)) {
          currentId = step.onFailure ?? null;
          if (!currentId) endReason = "failure_branch";
        } else {
          currentId = step.next ?? null;
        }
      }

      await finish("completed", endReason);
    } catch (e) {
      this.log.warn(`workflow run ${runId} failed: ${(e as Error).message}`);
      await finish("failed", "failed", (e as Error).message);
    }
  }

  /** Live facts for branch conditions (context-only when the loader is absent). */
  private async loadFacts(run: StepRun, conditions: BranchCondition[]): Promise<BranchFacts> {
    const ctx = run.context as unknown as Record<string, unknown>;
    if (!this.facts) return { context: ctx, contact: null, conversation: null, lastChannel: null, now: new Date() };
    return this.facts.load(run.workspaceId, { contactId: runContactId(run), conversationId: runConversationIdOf(run) }, ctx, conditions);
  }

  /** Send the question on the conversation's own channel; returns that conversation. */
  private async askQuestion(step: AskQuestionStep, run: StepRun, context: RunContext): Promise<string> {
    const conversationId = (await this.parity?.conversationFor(run)) ?? runConversationIdOf(run);
    if (!conversationId) throw new Error("Ask a question needs a conversation: this contact has not messaged the business yet");
    const text = questionText(step.config, resolveVariables(step.config.text, context));
    if (this.sender) await this.sender.sendText(run.workspaceId, conversationId, text);
    else await this.sendWhatsapp.execute(run.workspaceId, { message: text }, { ...context, trigger: { ...context.trigger, conversation: { id: conversationId } } });
    return conversationId;
  }

  /** The reply (validated and saved) or the timeout of a parked question. */
  private async resumeQuestion(
    step: AskQuestionStep,
    reply: RunReply | undefined,
    run: StepRun,
    context: RunContext,
  ): Promise<{ output: Record<string, unknown>; vars?: Record<string, unknown>; to: string | null; endReason?: EndReason }> {
    if (!reply) return { output: { timedOut: true }, to: step.onTimeout ?? null, endReason: "timeout" };
    const check = validateAnswer(step.config, reply.text);
    if (!check.valid) {
      return { output: { valid: false, answer: reply.text ?? "", reason: check.reason }, to: step.onFailure ?? null, endReason: "failure_branch" };
    }
    const saveTo = step.config.saveTo;
    let vars: Record<string, unknown> | undefined;
    if (saveTo?.key) {
      if (saveTo.kind === "var") {
        vars = { [saveTo.key]: check.value };
      } else {
        try {
          await this.updateData.execute(
            run.workspaceId,
            { operation: "update_contact_field", fields: [{ field: saveTo.key, value: String(check.value) }] },
            context,
            { workflowId: run.workflowId, contactId: runContactId(run), conversationId: runConversationIdOf(run) },
          );
        } catch (e) {
          return { output: { valid: false, answer: check.value, reason: "save_failed", error: (e as Error).message }, to: step.onFailure ?? null, endReason: "failure_branch" };
        }
      }
    }
    return { output: { valid: true, answer: check.value }, vars, to: step.next ?? null };
  }

  /**
   * Whether the run's contact opted out of marketing. The contact comes from
   * the trigger (contact, ticket or appointment payload) or, for message
   * triggers, from the trigger/ticket conversation.
   */
  private async contactOptedOut(workspaceId: string, context: RunContext): Promise<boolean> {
    const trigger = context.trigger ?? {};
    const ticket = trigger.ticket as { contactId?: string | null; conversationId?: string | null } | undefined;
    const contactId =
      (trigger.contact as { id?: string } | undefined)?.id ??
      ticket?.contactId ??
      (trigger.appointment as { contactId?: string } | undefined)?.contactId;
    const conversationId = (trigger.conversation as { id?: string } | undefined)?.id ?? ticket?.conversationId;
    const or: Prisma.ContactWhereInput[] = [];
    if (contactId) or.push({ id: contactId });
    if (conversationId) or.push({ conversations: { some: { id: conversationId } } });
    if (!or.length) return false;
    const hit = await this.prisma.contact.findFirst({
      where: { workspaceId, marketingOptOut: true, OR: or },
      select: { id: true },
    });
    return !!hit;
  }

  /** Locked, or the lookup failed: either way the message must not go out. */
  private async sendsBlocked(workspaceId: string): Promise<boolean> {
    try {
      return await this.paymentLock.isLocked(workspaceId);
    } catch (e) {
      this.log.warn(`payment lock lookup failed for ${workspaceId}: ${(e as Error).message}`);
      return true;
    }
  }

  private requireParity(): ParityStepExecutors {
    if (!this.parity) throw new Error("This step is not available");
    return this.parity;
  }

  private async executeAction(workspaceId: string, step: Step, context: RunContext, run: StepRun): Promise<StepOutcome> {
    switch (step.type) {
      case "send_whatsapp": {
        const hasOwn = !!(context.trigger.conversation as { id?: string } | undefined)?.id || !!(context.trigger.ticket as { conversationId?: string } | undefined)?.conversationId;
        const fallback = hasOwn ? null : await this.parity?.conversationFor(run);
        const out = fallback
          ? await this.sendWhatsapp.execute(workspaceId, step.config, context, fallback)
          : await this.sendWhatsapp.execute(workspaceId, step.config, context);
        return { output: out };
      }
      case "send_whatsapp_template":
        return { output: await this.sendWhatsappTemplate.execute(workspaceId, step.config, context) };
      case "ask_agent":
        return { output: await this.askAgent.execute(workspaceId, step.config, context) };
      case "update_data": {
        const info = run.workflowId || run.contactId
          ? { workflowId: run.workflowId || null, contactId: runContactId(run), conversationId: runConversationIdOf(run) }
          : null;
        return { output: info ? await this.updateData.execute(workspaceId, step.config, context, info) : await this.updateData.execute(workspaceId, step.config, context) };
      }
      case "notify_staff":
        if (!this.notifyStaff) throw new Error("notify_staff is not available");
        return { output: await this.notifyStaff.execute(workspaceId, step.config, context) };
      case "assign":
        return this.requireParity().assign(run, step.config);
      case "open_conversation":
        return this.requireParity().openConversation(run);
      case "close_conversation":
        return this.requireParity().closeConversation(run, step.config);
      case "add_comment":
        return this.requireParity().addComment(run, step.config);
      case "trigger_workflow":
        return this.requireParity().triggerWorkflow(run, step.config);
      case "update_lifecycle":
        return this.requireParity().updateLifecycle(run, step.config);
      case "send_capi_event":
        return this.requireParity().sendCapiEvent(run, step.config);
      case "create_order":
        return this.requireParity().createOrder(run, step.config);
      case "http_request":
        if (!this.http) throw new Error("HTTP requests are not available");
        return this.http.execute(workspaceId, step.config, context);
      default:
        throw new Error(`Step type "${step.type}" can't run here`);
    }
  }
}
