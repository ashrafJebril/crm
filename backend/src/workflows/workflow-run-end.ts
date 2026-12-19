import { Prisma } from "@prisma/client";
import type { ConversationEventsService } from "../conversation-events/conversation-events.service";
import type { PrismaService } from "../prisma/prisma.service";

/** Why a run ended (WorkflowRun.endReason). */
export const END_REASONS = [
  "completed",
  "failed",
  /** An empty failure lane (date outside hours, HTTP error, invalid answer…). */
  "failure_branch",
  /** The workflow was stopped (POST /workflows/:id/stop). */
  "stopped",
  /** The workflow was unpublished (deactivate). */
  "deactivated",
  /** A user stopped this run for the contact. */
  "manual_stop",
  "exit_condition",
  /** Runs live at most 7 days. */
  "lifetime_cap",
  /** SP-24: a system workflow switched off between trigger and send. */
  "workflow_inactive",
  /** An ask_question timed out with an empty timeout lane. */
  "timeout",
] as const;
export type EndReason = (typeof END_REASONS)[number];

export const RUN_LIFETIME_MS = 7 * 86_400_000;
export const ACTIVE_RUN_STATUSES = ["running", "waiting"];

/**
 * Timeline events for a run with a conversation (`workflow_started` /
 * `workflow_ended`). Test runs and conversation-less runs record nothing;
 * never throws.
 */
export async function recordRunEvent(
  events: ConversationEventsService | undefined,
  run: { workspaceId: string; workflowId: string; conversationId?: string | null; contactId?: string | null; isTest?: boolean },
  type: "workflow_started" | "workflow_ended",
  data: { workflowName?: string | null; endReason?: string | null },
): Promise<void> {
  if (!events || !run.conversationId || run.isTest) return;
  try {
    await events.record({
      workspaceId: run.workspaceId,
      conversationId: run.conversationId,
      contactId: run.contactId ?? null,
      type,
      actor: { type: "workflow", id: run.workflowId },
      data: {
        workflowId: run.workflowId,
        workflowName: data.workflowName ?? null,
        ...(type === "workflow_ended" ? { endReason: data.endReason ?? null } : {}),
      },
    });
  } catch {
    /* a timeline event never breaks the run */
  }
}

/**
 * Cancel every active (running/waiting) run matching `where` with an end
 * reason, recording `workflow_ended` on each run's conversation. Returns the
 * number of runs cancelled. The status guard lets a concurrent finish win.
 */
export async function cancelRuns(
  prisma: PrismaService,
  events: ConversationEventsService | undefined,
  where: Prisma.WorkflowRunWhereInput,
  endReason: EndReason,
  statuses: string[] = ACTIVE_RUN_STATUSES,
): Promise<number> {
  const runs = await prisma.workflowRun.findMany({
    where: { ...where, status: { in: statuses } },
    select: { id: true, workspaceId: true, workflowId: true, conversationId: true, contactId: true, isTest: true },
  });
  if (!runs.length) return 0;
  const names = new Map<string, string>();
  try {
    const wfs = await prisma.workflow.findMany({
      where: { id: { in: [...new Set(runs.map((r) => r.workflowId))] } },
      select: { id: true, name: true },
    });
    for (const w of wfs) names.set(w.id, w.name);
  } catch {
    /* names are a nicety */
  }
  let count = 0;
  for (const r of runs) {
    const res = await prisma.workflowRun.updateMany({
      where: { id: r.id, status: { in: statuses } },
      data: { status: "cancelled", endReason, completedAt: new Date(), resumeAt: null },
    });
    if (res.count === 0) continue;
    count++;
    await recordRunEvent(events, r, "workflow_ended", { workflowName: names.get(r.workflowId), endReason });
  }
  return count;
}
