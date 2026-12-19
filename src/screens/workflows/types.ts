// Workflow types for the builder, extending `@/lib/types` with the respond.io
// parity steps, edges and triggers. Mirrors backend/src/workflows/workflow-steps.ts,
// workflow-branch.ts and workflow-trigger-match.ts (the contract).
import type {
  Workflow as BaseWorkflow,
  WorkflowAiConditionConfig,
  WorkflowAskAgentConfig,
  WorkflowConditionConfig,
  WorkflowRun as BaseWorkflowRun,
  WorkflowSendWhatsappConfig,
  WorkflowSendWhatsappTemplateConfig,
  WorkflowTriggerType as BaseTriggerType,
} from "@/lib/types";

export type {
  WorkflowAiConditionConfig,
  WorkflowAskAgentConfig,
  WorkflowConditionConfig,
  WorkflowSendWhatsappConfig,
  WorkflowSendWhatsappTemplateConfig,
};
export type { WorkflowConditionOperator } from "@/lib/types";

export const PARITY_TRIGGER_TYPES = [
  "conversation_opened",
  "conversation_closed",
  "contact_tag_updated",
  "contact_field_updated",
  "lifecycle_updated",
  "click_to_chat_ad",
  "order_created",
  "manual",
  "shortcut",
] as const;
export type ParityTriggerType = (typeof PARITY_TRIGGER_TYPES)[number];
export type WorkflowTriggerType = BaseTriggerType | ParityTriggerType;

export type WorkflowStatus = "draft" | "active" | "stopped";

// ── conditions (branch, exit conditions, trigger conditions) ──────────────────

export const BRANCH_OPERATORS = [
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "gt",
  "lt",
  "between",
  "exists",
  "not_exists",
  "has_any",
  "has_all",
  "has_none",
  "before",
  "after",
] as const;
export type BranchOperator = (typeof BRANCH_OPERATORS)[number];

export const CONDITION_CATEGORIES = [
  "contact_field",
  "tag",
  "lifecycle",
  "variable",
  "assignee",
  "last_channel",
  "last_incoming",
  "last_outgoing",
  "conversation_status",
] as const;
export type ConditionCategory = (typeof CONDITION_CATEGORIES)[number];
export type TimeUnit = "minutes" | "hours" | "days";

export interface BranchCondition {
  category: ConditionCategory;
  field?: string;
  operator: BranchOperator;
  value?: string | number | boolean | string[] | null;
  value2?: string | number | null;
  unit?: TimeUnit;
}

export interface ConditionGroup {
  match: "all" | "any";
  conditions: BranchCondition[];
}

export interface BranchDef extends ConditionGroup {
  id: string;
  label: string;
}

export interface PayloadCondition {
  path: string;
  operator: BranchOperator;
  value?: string | number | boolean | string[] | null;
  value2?: string | number | null;
}

export const MAX_BRANCHES = 9;
export const MAX_CONDITIONS = 10;
export const MAX_STEPS = 100;
export const MAX_JUMPS = 10;
export const MAX_HTTP_HEADERS = 10;
export const MAX_MAPPINGS = 10;
export const MAX_CHOICE_OPTIONS = 10;
export const MAX_CHOICE_LENGTH = 20;
export const MAX_QUESTION_TIMEOUT_MINUTES = 7 * 24 * 60;
export const MAX_WAIT_MS = 7 * 86_400_000;

// ── step configs ──────────────────────────────────────────────────────────────

export interface WorkflowNotifyStaffConfig {
  recipient: "assignee" | "permitted" | "members";
  userIds?: string[];
  messageKey: string;
}

export const STANDARD_CONTACT_FIELDS = [
  "name",
  "firstName",
  "lastName",
  "email",
  "phone",
  "industry",
  "lifecycle",
  "source",
  "value",
] as const;

export interface FieldAssignment {
  field: string;
  value: string;
}

export type WorkflowUpdateDataConfig =
  | { operation: "add_tag"; tag: string }
  | { operation: "remove_tag"; tag: string }
  | { operation: "move_ticket_stage"; stageId: string }
  | { operation: "update_contact_field"; field?: string; value?: string; fields?: FieldAssignment[] };

export interface WorkflowDelayConfig {
  amount: number;
  unit: "seconds" | "minutes" | "hours" | "days";
}

export interface AssignConfig {
  target: "user" | "team" | "workspace" | "ai" | "unassign";
  userId?: string;
  teamId?: string;
  mode?: "round_robin" | "least_open" | "manual";
  onlineOnly?: boolean;
}
export type OpenConversationConfig = Record<string, never>;
export interface CloseConversationConfig {
  categoryName?: string;
  summary?: string;
}
export interface AddCommentConfig {
  text: string;
  mentions?: string[];
}
export interface JumpToConfig {
  stepId: string;
  maxJumps: number;
}
export interface TriggerWorkflowConfig {
  workflowId: string;
  stepId?: string;
}
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export interface TimeRange {
  from: string;
  to: string;
}
export type DateTimeConfig =
  | { timezone: string; mode: "business_hours"; hours: Partial<Record<Weekday, TimeRange[]>> }
  | { timezone: string; mode: "date_range"; from: string; to: string };
export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export interface HttpRequestConfig {
  method: (typeof HTTP_METHODS)[number];
  url: string;
  headers?: Array<{ key: string; value: string }>;
  body?: string;
  contentType?: string;
  saveStatusAs?: string;
  mappings?: Array<{ path: string; var: string }>;
}
export interface UpdateLifecycleConfig {
  key: string | null;
}
export interface SendCapiEventConfig {
  eventName: "Purchase" | "Lead";
  value?: string;
  currency?: string;
}
export interface CreateOrderConfig {
  value: string;
  currency?: string;
  note?: string;
}
export const QUESTION_TYPES = ["text", "number", "email", "phone", "url", "choice"] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];
export interface AskQuestionConfig {
  text: string;
  type: QuestionType;
  options?: string[];
  min?: number;
  max?: number;
  saveTo?: { kind: "field" | "var"; key: string };
  timeoutMinutes: number;
}
export interface BranchConfig {
  branches: BranchDef[];
}

// ── steps ─────────────────────────────────────────────────────────────────────

interface BaseStep {
  id: string;
  next?: string;
  onFailure?: string;
  failureBranch?: boolean;
}
type S<T extends string, C, X = unknown> = BaseStep & { type: T; config: C } & X;

export type WorkflowConditionStep = S<"condition", WorkflowConditionConfig, { thenNext?: string; elseNext?: string }>;
export type WorkflowAiConditionStep = S<"ai_condition", WorkflowAiConditionConfig, { thenNext?: string; elseNext?: string }>;
export type WorkflowBranchStep = S<"branch", BranchConfig, { branchNext?: Record<string, string>; elseNext?: string }>;
export type WorkflowAskQuestionStep = S<"ask_question", AskQuestionConfig, { onTimeout?: string }>;

export type WorkflowStep =
  | WorkflowConditionStep
  | WorkflowAiConditionStep
  | WorkflowBranchStep
  | S<"send_whatsapp", WorkflowSendWhatsappConfig>
  | S<"send_whatsapp_template", WorkflowSendWhatsappTemplateConfig>
  | S<"ask_agent", WorkflowAskAgentConfig>
  | S<"update_data", WorkflowUpdateDataConfig>
  | S<"notify_staff", WorkflowNotifyStaffConfig>
  | S<"delay", WorkflowDelayConfig>
  | S<"assign", AssignConfig>
  | S<"open_conversation", OpenConversationConfig>
  | S<"close_conversation", CloseConversationConfig>
  | S<"add_comment", AddCommentConfig>
  | S<"jump_to", JumpToConfig>
  | S<"trigger_workflow", TriggerWorkflowConfig>
  | S<"date_time", DateTimeConfig>
  | S<"http_request", HttpRequestConfig>
  | S<"update_lifecycle", UpdateLifecycleConfig>
  | S<"send_capi_event", SendCapiEventConfig>
  | S<"create_order", CreateOrderConfig>
  | WorkflowAskQuestionStep;

export type WorkflowStepType = WorkflowStep["type"];
export type StepOf<T extends WorkflowStepType> = Extract<WorkflowStep, { type: T }>;

export interface WorkflowStepGraph {
  entry: string | null;
  steps: Record<string, WorkflowStep>;
}

/** Steps whose failure lane always exists (an empty one ends the run). */
export const ALWAYS_FAILURE_LANE: WorkflowStepType[] = ["date_time", "http_request", "ask_question"];
/** Steps that can opt into a failure lane (`failureBranch: true`). */
export const OPTIONAL_FAILURE_LANE: WorkflowStepType[] = [
  "send_whatsapp",
  "send_whatsapp_template",
  "assign",
  "open_conversation",
  "close_conversation",
  "add_comment",
  "trigger_workflow",
  "update_data",
  "update_lifecycle",
  "send_capi_event",
  "create_order",
  "ask_agent",
];

export function hasFailureLane(step: WorkflowStep): boolean {
  return ALWAYS_FAILURE_LANE.includes(step.type) || (OPTIONAL_FAILURE_LANE.includes(step.type) && step.failureBranch === true);
}

// ── workflow + runs ───────────────────────────────────────────────────────────

export interface WorkflowSettings {
  allowManualStop?: boolean;
  oncePerContact?: boolean;
  exitConditions?: ConditionGroup | null;
}

export interface Workflow extends Omit<BaseWorkflow, "status" | "triggerType" | "steps"> {
  status: WorkflowStatus;
  triggerType: WorkflowTriggerType;
  steps: WorkflowStepGraph;
  settings?: WorkflowSettings;
  version?: number;
  description?: string | null;
}

export interface WorkflowRun extends Omit<BaseWorkflowRun, "stepsSnapshot" | "context"> {
  context: { trigger: Record<string, unknown>; steps: Record<string, unknown>; vars?: Record<string, unknown> };
  stepsSnapshot: WorkflowStepGraph;
  endReason?: string | null;
  contactId?: string | null;
  conversationId?: string | null;
  contact?: { id: string; name: string } | null;
}

export interface WorkflowRunsPage {
  items: WorkflowRun[];
  total: number;
}

export interface StepCount {
  entered: number;
  succeeded: number;
  failed: number;
}

export interface WorkflowStats {
  steps: Record<string, StepCount>;
  runs: { total: number; running: number; waiting: number; completed: number; failed: number; cancelled: number };
}

export interface WorkflowExportDoc {
  format: "tkana.workflow";
  schemaVersion: number;
  name: string;
  description?: string | null;
  triggerType: WorkflowTriggerType;
  triggerConfig: Record<string, unknown>;
  steps: WorkflowStepGraph;
  settings?: WorkflowSettings;
}
