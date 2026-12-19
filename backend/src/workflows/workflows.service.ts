import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional, PayloadTooLargeException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import * as crypto from "node:crypto";
import { ConversationEventsService } from "../conversation-events/conversation-events.service";
import { lifecycleError } from "../lifecycle/lifecycle-errors";
import { PermissionService } from "../permissions/permission.service";
import type { Viewer } from "../permissions/visibility";
import { PrismaService } from "../prisma/prisma.service";
import { WorkflowDispatchService } from "./workflow-dispatch.service";
import { ACTIVE_RUN_STATUSES, cancelRuns } from "./workflow-run-end";
import { StepGraph, validateStepGraph } from "./workflow-steps";
import { readSettings, validateSettings, validateTriggerConfig } from "./workflow-trigger-match";
import {
  CreateWorkflowDto,
  EXPORT_FORMAT,
  EXPORT_SCHEMA_VERSION,
  ListRunsQuery,
  MAX_EXPORT_BYTES,
  SYSTEM_ONLY_TRIGGER_TYPES,
  TestWorkflowDto,
  TriggerWorkflowDto,
  UpdateWorkflowDto,
  USER_TRIGGER_TYPES,
} from "./workflows.dto";

/** SP-24: a user workflow never takes a system-only trigger (also checked by the DTO). */
function assertUserTrigger(triggerType: string | undefined) {
  if (triggerType && (SYSTEM_ONLY_TRIGGER_TYPES as readonly string[]).includes(triggerType)) {
    throw new BadRequestException(`triggerType "${triggerType}" is reserved for automatic messages`);
  }
}

function bad(fn: () => unknown) {
  try {
    return fn();
  } catch (e) {
    throw new BadRequestException((e as Error).message);
  }
}

const shape = (w: {
  id: string;
  name: string;
  status: string;
  triggerType: string;
  triggerConfig: unknown;
  steps: unknown;
  webhookSecret: string | null;
  systemKey?: string | null;
  settings?: unknown;
  version?: number;
  description?: string | null;
  createdAt: Date;
  updatedAt: Date;
}) => ({
  id: w.id,
  name: w.name,
  status: w.status,
  triggerType: w.triggerType,
  triggerConfig: w.triggerConfig,
  steps: w.steps,
  webhookSecret: w.webhookSecret,
  /** SP-24: "lifecycle.<key>" for a system workflow (managed in Automatic messages). */
  systemKey: w.systemKey ?? null,
  /** Parity: {allowManualStop, oncePerContact, exitConditions}. */
  settings: (w.settings ?? {}) as Record<string, unknown>,
  version: w.version ?? 1,
  description: w.description ?? null,
  createdAt: w.createdAt,
  updatedAt: w.updatedAt,
});

const shapeRun = (r: {
  id: string;
  status: string;
  context: unknown;
  stepsSnapshot: unknown;
  result: unknown;
  isTest: boolean;
  error: string | null;
  startedAt: Date;
  completedAt: Date | null;
  workflowId?: string;
  contactId?: string | null;
  conversationId?: string | null;
  endReason?: string | null;
}) => ({
  id: r.id,
  workflowId: r.workflowId,
  status: r.status,
  context: r.context,
  stepsSnapshot: r.stepsSnapshot,
  result: r.result,
  isTest: r.isTest,
  error: r.error,
  startedAt: r.startedAt,
  completedAt: r.completedAt,
  contactId: r.contactId ?? null,
  conversationId: r.conversationId ?? null,
  endReason: r.endReason ?? null,
});

type ShapedRun = ReturnType<typeof shapeRun> & { contact?: { id: string; name: string } | null };

/** The DB conversation a run was triggered by, if any. Shapes emitted:
 *  message_received -> trigger.conversation.id (zernio.service.ts); ticket
 *  triggers -> trigger.ticket.conversationId; a flat trigger.conversationId
 *  (webhook/test payloads) is honoured too; parity runs store conversationId. */
export function runConversationId(context: unknown, stored?: string | null): string | null {
  if (stored) return stored;
  const t = (context as { trigger?: Record<string, any> } | null)?.trigger;
  if (!t || typeof t !== "object") return null;
  const id = t.conversation?.id ?? t.conversationId ?? t.ticket?.conversationId;
  return typeof id === "string" && id ? id : null;
}

/** A run with no conversation, shown to a restricted viewer: the trigger's
 *  message and the run result are stripped. */
function redactRun<R extends { context: unknown; result: unknown }>(run: R): R {
  const ctx = (run.context ?? {}) as Record<string, unknown>;
  const trigger = { ...((ctx.trigger ?? {}) as Record<string, unknown>) };
  delete trigger.message;
  return { ...run, context: { ...ctx, trigger }, result: null };
}

/** What a run's per-step output says about the step: failed or succeeded. */
export function stepFailed(output: unknown): boolean {
  if (!output || typeof output !== "object") return false;
  const o = output as Record<string, unknown>;
  return o.ok === false || o.valid === false || o.inside === false || o.timedOut === true || o.skipped === true;
}

@Injectable()
export class WorkflowsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatch: WorkflowDispatchService,
    @Optional() private readonly perm?: PermissionService,
    @Optional() private readonly events?: ConversationEventsService,
  ) {}

  /**
   * Restricted (assigned-only) viewers: runs on a conversation they cannot
   * see are dropped; runs with no conversation lose trigger.message and
   * result. Unrestricted viewers and internal callers get every run as-is.
   */
  private async scopeRuns<R extends ShapedRun>(workspaceId: string, runs: R[], viewer?: Viewer): Promise<R[]> {
    if (!this.perm) return runs;
    const ids = runs.map((r) => runConversationId(r.context, r.conversationId)).filter((x): x is string => !!x);
    const visible = await this.perm.visibleConversationIds(workspaceId, viewer, ids);
    if (!visible) return runs;
    const out: R[] = [];
    for (const r of runs) {
      const cid = runConversationId(r.context, r.conversationId);
      if (!cid) out.push(redactRun(r));
      else if (visible.has(cid)) out.push(r);
    }
    return out;
  }

  /** Attach {id, name} of each run's contact (one query). */
  private async withContacts(workspaceId: string, runs: ShapedRun[]): Promise<ShapedRun[]> {
    const ids = [...new Set(runs.map((r) => r.contactId).filter((x): x is string => !!x))];
    if (!ids.length || !this.prisma.contact?.findMany) return runs;
    const contacts = await this.prisma.contact.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true, name: true } });
    const byId = new Map(contacts.map((c) => [c.id, c]));
    return runs.map((r) => ({ ...r, contact: r.contactId ? (byId.get(r.contactId) ?? null) : null }));
  }

  async list(workspaceId: string) {
    const rows = await this.prisma.workflow.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(shape);
  }

  async get(workspaceId: string, id: string) {
    const row = await this.prisma.workflow.findFirst({ where: { id, workspaceId } });
    if (!row) throw new NotFoundException("Workflow not found");
    return shape(row);
  }

  async create(workspaceId: string, dto: CreateWorkflowDto) {
    assertUserTrigger(dto.triggerType);
    const graph = bad(() => validateStepGraph(dto.steps ?? { entry: null, steps: {} }, { strict: false })) as StepGraph;
    const triggerConfig = bad(() => validateTriggerConfig(dto.triggerType, dto.triggerConfig ?? {}));
    const settings = bad(() => validateSettings(dto.settings ?? {}));
    const row = await this.prisma.workflow.create({
      data: {
        workspaceId,
        name: dto.name,
        status: "draft",
        triggerType: dto.triggerType,
        triggerConfig: triggerConfig as Prisma.InputJsonValue,
        steps: graph as unknown as Prisma.InputJsonValue,
        webhookSecret: dto.triggerType === "webhook" ? crypto.randomBytes(24).toString("hex") : null,
        ...(dto.settings !== undefined ? { settings: settings as Prisma.InputJsonValue } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
      },
    });
    return shape(row);
  }

  async update(workspaceId: string, id: string, dto: UpdateWorkflowDto) {
    const existing = await this.get(workspaceId, id);
    // SP-24: a system workflow changes only through the lifecycle service.
    if (existing.systemKey) throw lifecycleError("workflows.system_locked");
    assertUserTrigger(dto.triggerType);
    let graph: StepGraph | undefined;
    if (dto.steps !== undefined) graph = bad(() => validateStepGraph(dto.steps, { strict: false })) as StepGraph;
    if (dto.triggerConfig !== undefined) bad(() => validateTriggerConfig(dto.triggerType ?? existing.triggerType, dto.triggerConfig));
    if (dto.settings !== undefined) bad(() => validateSettings(dto.settings));

    // webhookSecret must stay in sync with triggerType: minted when switching into
    // "webhook", cleared when switching away from it, untouched otherwise.
    let webhookSecret: string | null | undefined;
    if (dto.triggerType !== undefined && dto.triggerType !== existing.triggerType) {
      if (dto.triggerType === "webhook") {
        webhookSecret = crypto.randomBytes(24).toString("hex");
      } else if (existing.triggerType === "webhook") {
        webhookSecret = null;
      }
    }

    const row = await this.prisma.workflow.update({
      where: { id },
      data: {
        name: dto.name,
        triggerType: dto.triggerType,
        triggerConfig: dto.triggerConfig as Prisma.InputJsonValue | undefined,
        steps: graph as unknown as Prisma.InputJsonValue | undefined,
        webhookSecret,
        ...(dto.settings !== undefined ? { settings: dto.settings as Prisma.InputJsonValue } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
      },
    });
    return shape(row);
  }

  async remove(workspaceId: string, id: string) {
    const existing = await this.get(workspaceId, id);
    if (existing.systemKey) throw lifecycleError("workflows.system_locked");
    await this.prisma.workflow.delete({ where: { id } });
    return { ok: true };
  }

  /** `POST /workflows/:id/activate` (Publish). Bumps the version. A system
   *  workflow is switched on only through the lifecycle API: 409. */
  async activate(workspaceId: string, id: string) {
    const row = await this.prisma.workflow.findFirst({ where: { id, workspaceId } });
    if (!row) throw new NotFoundException("Workflow not found");
    if (row.systemKey) throw lifecycleError("workflows.system_locked");
    bad(() => validateTriggerConfig(row.triggerType, row.triggerConfig));
    bad(() => validateSettings(row.settings));
    return this.doActivate(id, row.steps, true);
  }

  /** SP-24, internal (the lifecycle service, after its enable gate). */
  async activateSystem(workspaceId: string, id: string) {
    const row = await this.prisma.workflow.findFirst({ where: { id, workspaceId } });
    if (!row || !row.systemKey) throw new NotFoundException("Workflow not found");
    return this.doActivate(id, row.steps, false);
  }

  private async doActivate(id: string, steps: unknown, bumpVersion: boolean) {
    const graph = bad(() => validateStepGraph(steps)) as StepGraph;
    if (!graph.entry) throw new BadRequestException("Workflow has no steps to run");
    const updated = await this.prisma.workflow.update({
      where: { id },
      data: bumpVersion ? { status: "active", version: { increment: 1 } } : { status: "active" },
    });
    return shape(updated);
  }

  /** `POST /workflows/:id/deactivate` (unpublish → draft): user workflows only;
   *  runs parked on a wait / question are cancelled (endReason deactivated). */
  async deactivate(workspaceId: string, id: string) {
    const existing = await this.get(workspaceId, id);
    if (existing.systemKey) throw lifecycleError("workflows.system_locked");
    const updated = await this.prisma.workflow.update({ where: { id }, data: { status: "draft" } });
    await cancelRuns(this.prisma, this.events, { workspaceId, workflowId: id }, "deactivated", ["waiting"]);
    return shape(updated);
  }

  /** `POST /workflows/:id/stop`: status stopped; every contact inside leaves (endReason stopped). */
  async stop(workspaceId: string, id: string) {
    const existing = await this.get(workspaceId, id);
    if (existing.systemKey) throw lifecycleError("workflows.system_locked");
    const updated = await this.prisma.workflow.update({ where: { id }, data: { status: "stopped" } });
    const cancelled = await cancelRuns(this.prisma, this.events, { workspaceId, workflowId: id }, "stopped", ACTIVE_RUN_STATUSES);
    return { ...shape(updated), cancelledRuns: cancelled };
  }

  /** SP-24, internal (the lifecycle toggle): switch off and cancel parked runs. */
  async deactivateSystem(workspaceId: string, id: string) {
    const existing = await this.get(workspaceId, id);
    if (!existing.systemKey) throw new NotFoundException("Workflow not found");
    const updated = await this.prisma.workflow.update({ where: { id }, data: { status: "draft" } });
    // SP-24: a system workflow switched off must not send later from a run
    // parked by the payment lock.
    await cancelRuns(this.prisma, this.events, { workspaceId, workflowId: id }, "workflow_inactive", ["waiting"]);
    return shape(updated);
  }

  /**
   * SP-24, internal (the lifecycle service only): create a system workflow
   * as a draft, or rewrite its trigger, config, steps and name. Its status is
   * changed only through activate / deactivate.
   */
  async upsertSystemWorkflow(
    workspaceId: string,
    systemKey: string,
    data: { name: string; triggerType: string; triggerConfig: Record<string, unknown>; steps: unknown },
  ) {
    const graph = bad(() => validateStepGraph(data.steps)) as StepGraph;
    const existing = await this.prisma.workflow.findFirst({ where: { workspaceId, systemKey } });
    const fields = {
      name: data.name,
      triggerType: data.triggerType,
      triggerConfig: data.triggerConfig as Prisma.InputJsonValue,
      steps: graph as unknown as Prisma.InputJsonValue,
    };
    const row = existing
      ? await this.prisma.workflow.update({ where: { id: existing.id }, data: fields })
      : await this.prisma.workflow.create({ data: { workspaceId, systemKey, status: "draft", webhookSecret: null, ...fields } });
    return shape(row);
  }

  /** `POST /workflows/:id/duplicate`: a draft copy (user workflows only). */
  async duplicate(workspaceId: string, id: string) {
    const src = await this.prisma.workflow.findFirst({ where: { id, workspaceId } });
    if (!src) throw new NotFoundException("Workflow not found");
    if (src.systemKey) throw lifecycleError("workflows.system_locked");
    const row = await this.prisma.workflow.create({
      data: {
        workspaceId,
        name: `${src.name} (copy)`.slice(0, 200),
        description: src.description ?? null,
        status: "draft",
        triggerType: src.triggerType,
        triggerConfig: (src.triggerConfig ?? {}) as Prisma.InputJsonValue,
        steps: (src.steps ?? { entry: null, steps: {} }) as Prisma.InputJsonValue,
        settings: (src.settings ?? {}) as Prisma.InputJsonValue,
        webhookSecret: src.triggerType === "webhook" ? crypto.randomBytes(24).toString("hex") : null,
      },
    });
    return shape(row);
  }

  /** `GET /workflows/:id/export`: a portable JSON document (≤400 KB, no secrets). */
  async exportDoc(workspaceId: string, id: string) {
    const w = await this.get(workspaceId, id);
    if (w.systemKey) throw lifecycleError("workflows.system_locked");
    const doc = {
      format: EXPORT_FORMAT,
      schemaVersion: EXPORT_SCHEMA_VERSION,
      name: w.name,
      description: w.description,
      triggerType: w.triggerType,
      triggerConfig: w.triggerConfig,
      steps: w.steps,
      settings: w.settings,
      exportedAt: new Date().toISOString(),
    };
    if (Buffer.byteLength(JSON.stringify(doc), "utf8") > MAX_EXPORT_BYTES) throw new PayloadTooLargeException("The workflow is larger than 400 KB");
    return doc;
  }

  /** `POST /workflows/import`: validate an exported document and create a draft. */
  async importDoc(workspaceId: string, body: unknown) {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequestException("The file is not a workflow export");
    if (Buffer.byteLength(JSON.stringify(body), "utf8") > MAX_EXPORT_BYTES) throw new PayloadTooLargeException("The workflow is larger than 400 KB");
    const doc = body as Record<string, unknown>;
    if (doc.format !== EXPORT_FORMAT) throw new BadRequestException("The file is not a workflow export");
    if (typeof doc.schemaVersion !== "number" || doc.schemaVersion > EXPORT_SCHEMA_VERSION) {
      throw new BadRequestException("This export comes from a newer version");
    }
    const name = typeof doc.name === "string" && doc.name.trim() ? doc.name.trim().slice(0, 200) : "Imported workflow";
    const triggerType = doc.triggerType as string;
    if (!(USER_TRIGGER_TYPES as readonly string[]).includes(triggerType)) throw new BadRequestException(`Unknown or reserved trigger "${String(triggerType)}"`);
    const graph = bad(() => validateStepGraph(doc.steps ?? { entry: null, steps: {} }, { strict: false })) as StepGraph;
    const triggerConfig = bad(() => validateTriggerConfig(triggerType, doc.triggerConfig ?? {}));
    const settings = bad(() => validateSettings(doc.settings ?? {}));
    const description = typeof doc.description === "string" ? doc.description.slice(0, 1000) : null;
    const row = await this.prisma.workflow.create({
      data: {
        workspaceId,
        name,
        description,
        status: "draft",
        triggerType,
        triggerConfig: triggerConfig as Prisma.InputJsonValue,
        steps: graph as unknown as Prisma.InputJsonValue,
        settings: settings as Prisma.InputJsonValue,
        webhookSecret: triggerType === "webhook" ? crypto.randomBytes(24).toString("hex") : null,
      },
    });
    return shape(row);
  }

  async test(workspaceId: string, id: string, dto: TestWorkflowDto) {
    const row = await this.prisma.workflow.findFirst({ where: { id, workspaceId } });
    if (!row) throw new NotFoundException("Workflow not found");
    // SP-24: a test run with any payload could send the real lifecycle template.
    if (row.systemKey) throw lifecycleError("workflows.system_locked");
    const run = await this.dispatch.startRun(row, dto.payload ?? {}, true);
    return { runId: run.id };
  }

  /** `POST /workflows/:id/trigger`: start a published manual-trigger workflow for a contact (API / AI). */
  async triggerManual(workspaceId: string, id: string, dto: TriggerWorkflowDto, viewer?: Viewer) {
    const row = await this.prisma.workflow.findFirst({ where: { id, workspaceId } });
    if (!row) throw new NotFoundException("Workflow not found");
    if (row.triggerType !== "manual") throw new BadRequestException("Only workflows with the Manual trigger can be started this way");
    if (row.status !== "active") throw new BadRequestException("Publish the workflow first");
    if (dto.conversationId && this.perm) {
      const visible = await this.perm.visibleConversationIds(workspaceId, viewer, [dto.conversationId]);
      if (visible && !visible.has(dto.conversationId)) throw new NotFoundException("Conversation not found");
    }
    let run: { id: string } | null;
    try {
      run = await this.dispatch.startManualRun(row, {
        contactId: dto.contactId,
        conversationId: dto.conversationId ?? null,
        stepId: dto.stepId ?? null,
        triggeredBy: { type: viewer?.limit ? "api" : "user", id: viewer?.userId ?? null },
      });
    } catch (e) {
      if ((e as Error).message === "Contact not found") throw new NotFoundException("Contact not found");
      throw e;
    }
    return run ? { ok: true, runId: run.id } : { ok: true, skipped: true };
  }

  /**
   * Runs of a workflow, newest first. Filters: contactId, status. Legacy
   * callers get the latest 50 as an array; `paged` returns {items, total}.
   */
  async listRuns(workspaceId: string, workflowId: string, viewer?: Viewer, query: Omit<ListRunsQuery, "paged"> = {}): Promise<ShapedRun[]> {
    return (await this.queryRuns(workspaceId, workflowId, viewer, query, false)).items;
  }

  /** `GET /workflows/:id/runs?paged=1`: {items, total, limit, offset}. */
  async listRunsPaged(workspaceId: string, workflowId: string, viewer?: Viewer, query: ListRunsQuery = {}) {
    return this.queryRuns(workspaceId, workflowId, viewer, query, true);
  }

  private async queryRuns(workspaceId: string, workflowId: string, viewer: Viewer | undefined, query: ListRunsQuery, paged: boolean) {
    await this.get(workspaceId, workflowId);
    const where: Prisma.WorkflowRunWhereInput = {
      workspaceId,
      workflowId,
      ...(query.contactId ? { contactId: query.contactId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const take = Math.min(Math.max(Number(query.limit ?? 50) || 50, 1), 200);
    const skip = Math.max(Number(query.offset ?? 0) || 0, 0);
    const rows = await this.prisma.workflowRun.findMany({ where, orderBy: { startedAt: "desc" }, take, skip });
    const scoped = await this.scopeRuns(workspaceId, await this.withContacts(workspaceId, rows.map(shapeRun)), viewer);
    const total = paged && this.prisma.workflowRun.count ? await this.prisma.workflowRun.count({ where }) : scoped.length;
    return { items: scoped, total, limit: take, offset: skip };
  }

  async getRun(workspaceId: string, workflowId: string, runId: string, viewer?: Viewer) {
    const row = await this.prisma.workflowRun.findFirst({ where: { id: runId, workspaceId, workflowId } });
    if (!row) throw new NotFoundException("Workflow run not found");
    const [run] = await this.scopeRuns(workspaceId, await this.withContacts(workspaceId, [shapeRun(row)]), viewer);
    if (!run) throw new NotFoundException("Workflow run not found");
    return run;
  }

  /**
   * `GET /workflows/:id/stats`: per-step entered / succeeded / failed counts
   * from the latest 5000 real runs' results, plus run counts by status.
   */
  async stats(workspaceId: string, workflowId: string) {
    await this.get(workspaceId, workflowId);
    const rows = await this.prisma.workflowRun.findMany({
      where: { workspaceId, workflowId, isTest: false },
      select: { status: true, result: true },
      orderBy: { startedAt: "desc" },
      take: 5000,
    });
    const steps: Record<string, { entered: number; succeeded: number; failed: number }> = {};
    const runs = { total: rows.length, running: 0, waiting: 0, completed: 0, failed: 0, cancelled: 0 };
    for (const r of rows) {
      if (r.status in runs && r.status !== "total") (runs as Record<string, number>)[r.status]++;
      for (const [stepId, output] of Object.entries((r.result ?? {}) as Record<string, unknown>)) {
        const s = (steps[stepId] ??= { entered: 0, succeeded: 0, failed: 0 });
        s.entered++;
        if (stepFailed(output)) s.failed++;
        else s.succeeded++;
      }
    }
    return { steps, runs };
  }

  /** `GET /contacts/:id/workflow-runs`: the contact's runs (active only with `active`). */
  async contactRuns(workspaceId: string, contactId: string, viewer?: Viewer, activeOnly = false) {
    const contact = await this.prisma.contact.findFirst({ where: { id: contactId, workspaceId }, select: { id: true } });
    if (!contact) throw new NotFoundException("Contact not found");
    const rows = await this.prisma.workflowRun.findMany({
      where: { workspaceId, contactId, isTest: false, ...(activeOnly ? { status: { in: ACTIVE_RUN_STATUSES } } : {}) },
      orderBy: { startedAt: "desc" },
      take: 50,
    });
    const wfs = rows.length
      ? await this.prisma.workflow.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.workflowId))] } }, select: { id: true, name: true, settings: true } })
      : [];
    const byId = new Map(wfs.map((w) => [w.id, w]));
    const manager = this.perm ? await this.perm.viewerCan(workspaceId, viewer, "workflows.update") : true;
    const scoped = await this.scopeRuns(workspaceId, rows.map(shapeRun), viewer);
    return scoped.map((r) => {
      const wf = byId.get(r.workflowId ?? "");
      const active = ACTIVE_RUN_STATUSES.includes(r.status);
      return {
        id: r.id,
        workflowId: r.workflowId,
        workflowName: wf?.name ?? null,
        status: r.status,
        endReason: r.endReason,
        conversationId: r.conversationId,
        startedAt: r.startedAt,
        completedAt: r.completedAt,
        canStop: active && (manager || !!readSettings(wf?.settings).allowManualStop),
      };
    });
  }

  /**
   * `POST /workflows/runs/:runId/stop`: take the contact out of one run.
   * Allowed when the workflow allows it (settings.allowManualStop) or for
   * members who manage workflows.
   */
  async stopRun(workspaceId: string, runId: string, viewer?: Viewer) {
    const run = await this.prisma.workflowRun.findFirst({ where: { id: runId, workspaceId } });
    if (!run) throw new NotFoundException("Workflow run not found");
    const [visible] = await this.scopeRuns(workspaceId, [shapeRun(run)], viewer);
    if (!visible) throw new NotFoundException("Workflow run not found");
    const wf = await this.prisma.workflow.findFirst({ where: { id: run.workflowId, workspaceId }, select: { settings: true, systemKey: true } });
    if (wf?.systemKey) throw lifecycleError("workflows.system_locked");
    const manager = this.perm ? await this.perm.viewerCan(workspaceId, viewer, "workflows.update") : true;
    if (!manager && !readSettings(wf?.settings).allowManualStop) {
      throw new ForbiddenException("This workflow can't be stopped for a contact");
    }
    if (!ACTIVE_RUN_STATUSES.includes(run.status)) return { ok: true, stopped: false, status: run.status };
    const n = await cancelRuns(this.prisma, this.events, { id: runId, workspaceId }, "manual_stop");
    return { ok: true, stopped: n > 0 };
  }
}
