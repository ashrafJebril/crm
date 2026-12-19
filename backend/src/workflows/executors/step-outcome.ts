import type { RunContext } from "../workflow-variables";

/**
 * What a parity step executor hands back to the runner.
 *  - `output` is recorded in run.result[stepId] and context.steps[stepId];
 *  - `vars` are merged into context.vars ({{vars.x}});
 *  - `failed` routes the run down the step's failure lane (not an exception:
 *    e.g. an HTTP 500, a date outside business hours, an unqualified assign).
 * A thrown error is a failure too: it takes the failure lane when the step has
 * one, else it fails the run.
 */
export interface StepOutcome {
  output: Record<string, unknown>;
  vars?: Record<string, unknown>;
  failed?: boolean;
}

/** The run a step executes in (subjects resolved by the dispatcher). */
export interface StepRun {
  id: string;
  workspaceId: string;
  workflowId: string;
  contactId: string | null;
  conversationId: string | null;
  context: RunContext;
  isTest: boolean;
}

/** The run's contact: the stored subject, else the trigger payload. */
export function runContactId(run: Pick<StepRun, "contactId" | "context">): string | null {
  if (run.contactId) return run.contactId;
  const t = (run.context?.trigger ?? {}) as Record<string, any>;
  const id = t.contact?.id ?? t.conversation?.contactId ?? t.ticket?.contactId ?? t.appointment?.contactId ?? t.order?.contactId;
  return typeof id === "string" && id ? id : null;
}

/** The run's conversation: the stored subject, else the trigger payload. */
export function runConversationIdOf(run: Pick<StepRun, "conversationId" | "context">): string | null {
  if (run.conversationId) return run.conversationId;
  const t = (run.context?.trigger ?? {}) as Record<string, any>;
  const id = t.conversation?.id ?? t.conversationId ?? t.ticket?.conversationId;
  return typeof id === "string" && id ? id : null;
}
