import { BranchDef, MAX_BRANCHES, validateGroup } from "./workflow-branch";
import { VAR_NAME } from "./workflow-variables";

export type ConditionOperator = "equals" | "not_equals" | "contains" | "not_contains";

export interface ConditionConfig {
  field: string;
  operator: ConditionOperator;
  value: string;
}

export interface AiConditionConfig {
  prompt: string;
}

export interface SendWhatsappConfig {
  message: string;
}

/**
 * An approved Meta template, the only message WhatsApp accepts outside the
 * 24-hour customer-service window. `variables` fill the body's {{1}}, {{2}}…
 * in order and may themselves contain workflow {{variable}} tokens.
 */
export interface SendWhatsappTemplateConfig {
  name: string;
  language: string;
  variables: string[];
  /**
   * SP-24: AR/EN variants. When present the executor picks the language from
   * the conversation (else the workspace) and sends only an approved variant,
   * falling back to the other approved one (each may carry its own variables).
   */
  variants?: Partial<Record<"ar" | "en", { name: string; language: string; variables?: string[] }>>;
}

/** SP-24: an in-app notification to staff (no customer send). */
export interface NotifyStaffConfig {
  recipient: "assignee" | "permitted" | "members";
  userIds?: string[];
  messageKey: "lifecycle.ticket_opened" | "lifecycle.new_lead";
}

export interface AskAgentConfig {
  prompt: string;
}

/** Standard contact fields a workflow may write (anything else is a custom field key). */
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
  /** A standard field (STANDARD_CONTACT_FIELDS) or a custom field key (optionally `custom:<key>`). */
  field: string;
  /** May contain {{variables}}; an empty result clears a custom field. */
  value: string;
}

export type UpdateDataConfig =
  | { operation: "add_tag"; tag: string }
  | { operation: "remove_tag"; tag: string }
  | { operation: "move_ticket_stage"; stageId: string }
  | {
      operation: "update_contact_field";
      /** Legacy single assignment (still accepted). */
      field?: string;
      value?: string;
      /** Parity: several assignments, standard and custom fields. */
      fields?: FieldAssignment[];
    };

export const DELAY_UNITS = ["seconds", "minutes", "hours", "days"] as const;
export interface DelayConfig {
  amount: number;
  unit: (typeof DELAY_UNITS)[number];
}

// ── parity step configs ───────────────────────────────────────────────────────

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
  /** Note body; {{variables}} and @[name](user:<id>) mention tokens allowed. */
  text: string;
  /** Extra user ids to mention (notified like an @mention). */
  mentions?: string[];
}

export interface JumpToConfig {
  stepId: string;
  /** How many times this jump may fire per run (1..10); then the run continues to `next`. */
  maxJumps: number;
}

export interface TriggerWorkflowConfig {
  /** An active workflow with the `manual` trigger. */
  workflowId: string;
  /** Start at this step instead of the target's entry. */
  stepId?: string;
}

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export interface TimeRange {
  from: string; // "HH:mm"
  to: string; // "HH:mm" (to < from spans midnight)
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
  /** Run variable that receives the HTTP status code. */
  saveStatusAs?: string;
  /** JSONPath subset (`$.a.b[0].c`) → run variable. */
  mappings?: Array<{ path: string; var: string }>;
}

export interface UpdateLifecycleConfig {
  /** LifecycleStage.key; null clears the stage. */
  key: string | null;
}

export interface SendCapiEventConfig {
  eventName: "Purchase" | "Lead";
  /** Number or {{variable}}. */
  value?: string;
  currency?: string;
}

export interface CreateOrderConfig {
  /** Number or {{variable}}. */
  value: string;
  currency?: string;
  note?: string;
}

export const QUESTION_TYPES = ["text", "number", "email", "phone", "url", "choice"] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];
export interface AskQuestionConfig {
  text: string;
  type: QuestionType;
  /** choice: ≤10 options, each ≤20 chars. */
  options?: string[];
  /** number: optional bounds. */
  min?: number;
  max?: number;
  saveTo?: { kind: "field" | "var"; key: string };
  /** 1..10080 (7 days). */
  timeoutMinutes: number;
}

export interface BranchConfig {
  branches: BranchDef[];
}

// ── steps ─────────────────────────────────────────────────────────────────────

interface BaseStep {
  id: string;
  /** Success / default edge. */
  next?: string;
  /**
   * Failure edge. Always present (maybe empty) on date_time, http_request and
   * ask_question; on other action steps only when `failureBranch` is true.
   * An empty failure lane ends the run (endReason "failure_branch").
   */
  onFailure?: string;
  /** Opt-in failure lane for action steps (send_whatsapp, templates, assign…). */
  failureBranch?: boolean;
}

export interface ConditionStep extends BaseStep {
  type: "condition";
  config: ConditionConfig;
  thenNext?: string;
  elseNext?: string;
}

export interface AiConditionStep extends BaseStep {
  type: "ai_condition";
  config: AiConditionConfig;
  thenNext?: string;
  elseNext?: string;
}

export interface BranchStep extends BaseStep {
  type: "branch";
  config: BranchConfig;
  /** branch id → first step of its lane. */
  branchNext?: Record<string, string>;
  elseNext?: string;
}

export interface SendWhatsappStep extends BaseStep {
  type: "send_whatsapp";
  config: SendWhatsappConfig;
}

export interface SendWhatsappTemplateStep extends BaseStep {
  type: "send_whatsapp_template";
  config: SendWhatsappTemplateConfig;
}

export interface AskAgentStep extends BaseStep {
  type: "ask_agent";
  config: AskAgentConfig;
}

export interface UpdateDataStep extends BaseStep {
  type: "update_data";
  config: UpdateDataConfig;
}

export interface NotifyStaffStep extends BaseStep {
  type: "notify_staff";
  config: NotifyStaffConfig;
}

export interface DelayStep extends BaseStep {
  type: "delay";
  config: DelayConfig;
}

export interface AssignStep extends BaseStep {
  type: "assign";
  config: AssignConfig;
}
export interface OpenConversationStep extends BaseStep {
  type: "open_conversation";
  config: OpenConversationConfig;
}
export interface CloseConversationStep extends BaseStep {
  type: "close_conversation";
  config: CloseConversationConfig;
}
export interface AddCommentStep extends BaseStep {
  type: "add_comment";
  config: AddCommentConfig;
}
export interface JumpToStep extends BaseStep {
  type: "jump_to";
  config: JumpToConfig;
}
export interface TriggerWorkflowStep extends BaseStep {
  type: "trigger_workflow";
  config: TriggerWorkflowConfig;
}
export interface DateTimeStep extends BaseStep {
  type: "date_time";
  config: DateTimeConfig;
}
export interface HttpRequestStep extends BaseStep {
  type: "http_request";
  config: HttpRequestConfig;
}
export interface UpdateLifecycleStep extends BaseStep {
  type: "update_lifecycle";
  config: UpdateLifecycleConfig;
}
export interface SendCapiEventStep extends BaseStep {
  type: "send_capi_event";
  config: SendCapiEventConfig;
}
export interface CreateOrderStep extends BaseStep {
  type: "create_order";
  config: CreateOrderConfig;
}
export interface AskQuestionStep extends BaseStep {
  type: "ask_question";
  config: AskQuestionConfig;
  onTimeout?: string;
}

export type Step =
  | ConditionStep
  | AiConditionStep
  | BranchStep
  | SendWhatsappStep
  | SendWhatsappTemplateStep
  | AskAgentStep
  | UpdateDataStep
  | NotifyStaffStep
  | DelayStep
  | AssignStep
  | OpenConversationStep
  | CloseConversationStep
  | AddCommentStep
  | JumpToStep
  | TriggerWorkflowStep
  | DateTimeStep
  | HttpRequestStep
  | UpdateLifecycleStep
  | SendCapiEventStep
  | CreateOrderStep
  | AskQuestionStep;

export interface StepGraph {
  entry: string | null;
  steps: Record<string, Step>;
}

export interface StoredCursor {
  stepId: string | null;
  /** Parity: the run is parked on an ask_question step waiting for the contact's reply. */
  awaiting?: "reply";
  /** When the question was sent (ISO). */
  since?: string;
}

export function initialCursor(graph: StepGraph): StoredCursor {
  return { stepId: graph.entry };
}

export const MAX_STEPS = 100;
export const MAX_WAIT_MS = 7 * 86_400_000;
export const MAX_QUESTION_TIMEOUT_MINUTES = 7 * 24 * 60;
export const MAX_JUMPS = 10;
export const MAX_HTTP_HEADERS = 10;
export const MAX_MAPPINGS = 10;
export const MAX_CHOICE_OPTIONS = 10;
export const MAX_CHOICE_LENGTH = 20;

export const STEP_TYPES = [
  "condition",
  "ai_condition",
  "branch",
  "send_whatsapp",
  "send_whatsapp_template",
  "ask_agent",
  "update_data",
  "notify_staff",
  "delay",
  "assign",
  "open_conversation",
  "close_conversation",
  "add_comment",
  "jump_to",
  "trigger_workflow",
  "date_time",
  "http_request",
  "update_lifecycle",
  "send_capi_event",
  "create_order",
  "ask_question",
] as const;

/** Steps whose failure lane always exists (an empty one ends the run). */
export const ALWAYS_FAILURE_LANE: ReadonlyArray<Step["type"]> = ["date_time", "http_request", "ask_question"];
/** Steps that may opt into a failure lane with `failureBranch: true`. */
export const OPTIONAL_FAILURE_LANE: ReadonlyArray<Step["type"]> = [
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

export function hasFailureLane(step: Step): boolean {
  return ALWAYS_FAILURE_LANE.includes(step.type) || (OPTIONAL_FAILURE_LANE.includes(step.type) && step.failureBranch === true);
}

/** Every outgoing edge of a step, by lane name (jump_to's target is not an edge). */
export function edgesOf(step: Step): Array<{ lane: string; to: string | undefined }> {
  const out: Array<{ lane: string; to: string | undefined }> = [];
  if (step.type === "condition" || step.type === "ai_condition") {
    out.push({ lane: "then", to: step.thenNext }, { lane: "else", to: step.elseNext });
    return out;
  }
  if (step.type === "branch") {
    for (const b of step.config.branches ?? []) out.push({ lane: `branch:${b.id}`, to: step.branchNext?.[b.id] });
    out.push({ lane: "else", to: step.elseNext });
    return out;
  }
  out.push({ lane: "next", to: step.next });
  if (hasFailureLane(step)) out.push({ lane: "failure", to: step.onFailure });
  if (step.type === "ask_question") out.push({ lane: "timeout", to: step.onTimeout });
  return out;
}

const NOTIFY_RECIPIENTS = ["assignee", "permitted", "members"];
const NOTIFY_MESSAGE_KEYS = ["lifecycle.ticket_opened", "lifecycle.new_lead"];

const CONDITION_OPERATORS: ConditionOperator[] = ["equals", "not_equals", "contains", "not_contains"];
const UPDATE_DATA_OPERATIONS = ["add_tag", "remove_tag", "move_ticket_stage", "update_contact_field"];
const ASSIGN_TARGETS = ["user", "team", "workspace", "ai", "unassign"];
const ASSIGN_MODES = ["round_robin", "least_open", "manual"];
const DELAY_MS: Record<DelayConfig["unit"], number> = { seconds: 1000, minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;

export function delayMs(config: DelayConfig): number {
  return config.amount * DELAY_MS[config.unit];
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function requireString(v: unknown, label: string): string {
  if (typeof v !== "string") throw new Error(`${label} must be a string`);
  return v;
}

function requireNonEmptyString(v: unknown, label: string, strict: boolean): string {
  const s = requireString(v, label);
  if (strict && s.trim().length === 0) throw new Error(`${label} must be a non-empty string`);
  return s;
}

function optionalString(v: unknown, label: string): void {
  if (v !== undefined && v !== null && typeof v !== "string") throw new Error(`${label} must be a string`);
}

function requireVarName(v: unknown, label: string, strict: boolean): void {
  const s = requireString(v, label);
  if ((strict || s.length > 0) && !VAR_NAME.test(s)) throw new Error(`${label} must be a variable name (letters, digits, _; ≤30)`);
}

function validateConfig(type: Step["type"], config: unknown, strict: boolean): void {
  if (!isObject(config)) throw new Error(`step config must be an object (type=${type})`);

  switch (type) {
    case "condition": {
      requireNonEmptyString(config.field, "condition.field", strict);
      if (!CONDITION_OPERATORS.includes(config.operator as ConditionOperator)) {
        throw new Error(`condition.operator must be one of ${CONDITION_OPERATORS.join(", ")}`);
      }
      requireNonEmptyString(config.value, "condition.value", strict);
      return;
    }
    case "ai_condition":
      requireNonEmptyString(config.prompt, "ai_condition.prompt", strict);
      return;
    case "branch": {
      if (!Array.isArray(config.branches)) throw new Error("branch.branches must be a list");
      if (config.branches.length > MAX_BRANCHES) throw new Error(`branch allows at most ${MAX_BRANCHES} branches`);
      if (strict && config.branches.length === 0) throw new Error("branch needs at least one branch");
      const ids = new Set<string>();
      config.branches.forEach((b, i) => {
        if (!isObject(b)) throw new Error(`branch.branches[${i}] must be an object`);
        const id = requireNonEmptyString(b.id, `branch.branches[${i}].id`, true);
        if (ids.has(id)) throw new Error(`branch.branches[${i}].id is duplicated`);
        ids.add(id);
        requireString(b.label, `branch.branches[${i}].label`);
        validateGroup(b, `branch.branches[${i}]`);
        if (strict && (b.conditions as unknown[]).length === 0) throw new Error(`branch "${String(b.label) || id}" needs a condition`);
      });
      return;
    }
    case "send_whatsapp":
      requireNonEmptyString(config.message, "send_whatsapp.message", strict);
      return;
    case "send_whatsapp_template": {
      requireNonEmptyString(config.name, "send_whatsapp_template.name", strict);
      requireNonEmptyString(config.language, "send_whatsapp_template.language", strict);
      if (!Array.isArray(config.variables) || config.variables.some((v) => typeof v !== "string")) {
        throw new Error("send_whatsapp_template.variables must be an array of strings");
      }
      if (strict && config.variables.some((v) => v.trim().length === 0)) {
        throw new Error("send_whatsapp_template.variables must all be filled in");
      }
      if (config.variants !== undefined) {
        if (!isObject(config.variants)) throw new Error("send_whatsapp_template.variants must be an object");
        for (const [lang, v] of Object.entries(config.variants)) {
          if (lang !== "ar" && lang !== "en") throw new Error("send_whatsapp_template.variants keys must be ar or en");
          if (!isObject(v)) throw new Error(`send_whatsapp_template.variants.${lang} must be an object`);
          requireNonEmptyString(v.name, `send_whatsapp_template.variants.${lang}.name`, true);
          requireNonEmptyString(v.language, `send_whatsapp_template.variants.${lang}.language`, true);
          if (v.variables !== undefined && (!Array.isArray(v.variables) || v.variables.some((x) => typeof x !== "string"))) {
            throw new Error(`send_whatsapp_template.variants.${lang}.variables must be an array of strings`);
          }
        }
      }
      return;
    }
    case "notify_staff": {
      if (!NOTIFY_RECIPIENTS.includes(config.recipient as string)) {
        throw new Error(`notify_staff.recipient must be one of ${NOTIFY_RECIPIENTS.join(", ")}`);
      }
      if (!NOTIFY_MESSAGE_KEYS.includes(config.messageKey as string)) {
        throw new Error(`notify_staff.messageKey must be one of ${NOTIFY_MESSAGE_KEYS.join(", ")}`);
      }
      if (config.userIds !== undefined && (!Array.isArray(config.userIds) || config.userIds.some((x) => typeof x !== "string"))) {
        throw new Error("notify_staff.userIds must be an array of strings");
      }
      return;
    }
    case "ask_agent":
      requireNonEmptyString(config.prompt, "ask_agent.prompt", strict);
      return;
    case "delay": {
      if (typeof config.amount !== "number" || !Number.isFinite(config.amount) || config.amount <= 0) {
        throw new Error("delay.amount must be a positive number");
      }
      if (!DELAY_UNITS.includes(config.unit as DelayConfig["unit"])) {
        throw new Error(`delay.unit must be one of ${DELAY_UNITS.join(", ")}`);
      }
      if (delayMs(config as unknown as DelayConfig) > MAX_WAIT_MS) throw new Error("delay can be at most 7 days");
      return;
    }
    case "update_data": {
      if (!UPDATE_DATA_OPERATIONS.includes(config.operation as string)) {
        throw new Error(`update_data.operation must be one of ${UPDATE_DATA_OPERATIONS.join(", ")}`);
      }
      if (config.operation === "add_tag" || config.operation === "remove_tag") {
        requireNonEmptyString(config.tag, "update_data.tag", strict);
      } else if (config.operation === "move_ticket_stage") {
        requireNonEmptyString(config.stageId, "update_data.stageId", strict);
      } else if (config.operation === "update_contact_field") {
        const list: unknown[] = Array.isArray(config.fields)
          ? config.fields
          : config.fields === undefined
            ? [{ field: config.field, value: config.value }]
            : (() => {
                throw new Error("update_data.fields must be a list");
              })();
        if (strict && list.length === 0) throw new Error("update_data.fields needs at least one field");
        if (list.length > 20) throw new Error("update_data.fields allows at most 20 fields");
        list.forEach((f, i) => {
          if (!isObject(f)) throw new Error(`update_data.fields[${i}] must be an object`);
          const field = requireNonEmptyString(f.field, `update_data.field`, strict);
          if (field.trim() === "" && !strict) return;
          // Custom field keys are checked when the step runs (the workspace's defs).
          if (!/^(custom:)?[A-Za-z0-9_]{1,64}$/.test(field)) throw new Error(`update_data.field "${field}" is not a field key`);
          requireString(f.value ?? "", `update_data.value`);
        });
      }
      return;
    }
    case "assign": {
      if (!ASSIGN_TARGETS.includes(config.target as string)) throw new Error(`assign.target must be one of ${ASSIGN_TARGETS.join(", ")}`);
      if (config.target === "user") requireNonEmptyString(config.userId ?? "", "assign.userId", strict);
      if (config.target === "team") requireNonEmptyString(config.teamId ?? "", "assign.teamId", strict);
      if (config.mode !== undefined && !ASSIGN_MODES.includes(config.mode as string)) throw new Error(`assign.mode must be one of ${ASSIGN_MODES.join(", ")}`);
      if (config.onlineOnly !== undefined && typeof config.onlineOnly !== "boolean") throw new Error("assign.onlineOnly must be a boolean");
      return;
    }
    case "open_conversation":
      return;
    case "close_conversation":
      optionalString(config.categoryName, "close_conversation.categoryName");
      optionalString(config.summary, "close_conversation.summary");
      if (typeof config.summary === "string" && config.summary.length > 2000) throw new Error("close_conversation.summary is too long (max 2000)");
      return;
    case "add_comment":
      requireNonEmptyString(config.text, "add_comment.text", strict);
      if ((config.text as string).length > 5000) throw new Error("add_comment.text is too long (max 5000)");
      if (config.mentions !== undefined && (!Array.isArray(config.mentions) || config.mentions.some((x) => typeof x !== "string"))) {
        throw new Error("add_comment.mentions must be an array of user ids");
      }
      return;
    case "jump_to": {
      requireNonEmptyString(config.stepId, "jump_to.stepId", strict);
      if (typeof config.maxJumps !== "number" || !Number.isInteger(config.maxJumps) || config.maxJumps < 1 || config.maxJumps > MAX_JUMPS) {
        throw new Error(`jump_to.maxJumps must be an integer 1..${MAX_JUMPS}`);
      }
      return;
    }
    case "trigger_workflow":
      requireNonEmptyString(config.workflowId, "trigger_workflow.workflowId", strict);
      optionalString(config.stepId, "trigger_workflow.stepId");
      return;
    case "date_time": {
      const tz = requireNonEmptyString(config.timezone, "date_time.timezone", strict);
      if (tz && !isValidTimezone(tz)) throw new Error(`date_time.timezone "${tz}" is not a time zone`);
      if (config.mode === "business_hours") {
        if (!isObject(config.hours)) throw new Error("date_time.hours must be an object");
        let any = false;
        for (const [day, ranges] of Object.entries(config.hours)) {
          if (!WEEKDAYS.includes(day as Weekday)) throw new Error(`date_time.hours: unknown day "${day}"`);
          if (!Array.isArray(ranges) || ranges.length > 5) throw new Error(`date_time.hours.${day} must be a list of at most 5 ranges`);
          for (const r of ranges) {
            if (!isObject(r) || typeof r.from !== "string" || typeof r.to !== "string" || !HHMM.test(r.from) || !HHMM.test(r.to)) {
              throw new Error(`date_time.hours.${day} ranges need from/to as HH:mm`);
            }
            if (r.from === r.to) throw new Error(`date_time.hours.${day}: a range cannot start and end at the same time`);
            any = true;
          }
        }
        if (strict && !any) throw new Error("date_time needs business hours on at least one day");
      } else if (config.mode === "date_range") {
        const from = requireNonEmptyString(config.from, "date_time.from", strict);
        const to = requireNonEmptyString(config.to, "date_time.to", strict);
        if ((strict || from) && !LOCAL_DATETIME.test(from)) throw new Error("date_time.from must be YYYY-MM-DDTHH:mm");
        if ((strict || to) && !LOCAL_DATETIME.test(to)) throw new Error("date_time.to must be YYYY-MM-DDTHH:mm");
        if (from && to && from >= to) throw new Error("date_time.from must be before date_time.to");
      } else {
        throw new Error("date_time.mode must be business_hours or date_range");
      }
      return;
    }
    case "http_request": {
      if (!HTTP_METHODS.includes(config.method as HttpRequestConfig["method"])) throw new Error(`http_request.method must be one of ${HTTP_METHODS.join(", ")}`);
      const url = requireNonEmptyString(config.url, "http_request.url", strict);
      if (url && !/^https?:\/\//i.test(url) && !url.startsWith("{{")) throw new Error("http_request.url must start with http:// or https://");
      if (config.headers !== undefined) {
        if (!Array.isArray(config.headers) || config.headers.length > MAX_HTTP_HEADERS) throw new Error(`http_request.headers allows at most ${MAX_HTTP_HEADERS} headers`);
        config.headers.forEach((h, i) => {
          if (!isObject(h)) throw new Error(`http_request.headers[${i}] must be an object`);
          const key = requireNonEmptyString(h.key, `http_request.headers[${i}].key`, strict);
          if (key && !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(key)) throw new Error(`http_request.headers[${i}].key is not a header name`);
          requireString(h.value, `http_request.headers[${i}].value`);
        });
      }
      optionalString(config.body, "http_request.body");
      if (typeof config.body === "string" && config.body.length > 100_000) throw new Error("http_request.body is too long");
      optionalString(config.contentType, "http_request.contentType");
      if (config.saveStatusAs !== undefined && config.saveStatusAs !== "") requireVarName(config.saveStatusAs, "http_request.saveStatusAs", strict);
      if (config.mappings !== undefined) {
        if (!Array.isArray(config.mappings) || config.mappings.length > MAX_MAPPINGS) throw new Error(`http_request.mappings allows at most ${MAX_MAPPINGS} mappings`);
        config.mappings.forEach((m, i) => {
          if (!isObject(m)) throw new Error(`http_request.mappings[${i}] must be an object`);
          const p = requireNonEmptyString(m.path, `http_request.mappings[${i}].path`, strict);
          if (p && !p.startsWith("$")) throw new Error(`http_request.mappings[${i}].path must start with $`);
          requireVarName(m.var, `http_request.mappings[${i}].var`, strict);
        });
      }
      return;
    }
    case "update_lifecycle":
      if (config.key !== null && typeof config.key !== "string") throw new Error("update_lifecycle.key must be a stage key or null");
      if (strict && typeof config.key === "string" && !config.key.trim()) throw new Error("update_lifecycle.key must be a stage key or null");
      return;
    case "send_capi_event":
      if (config.eventName !== "Purchase" && config.eventName !== "Lead") throw new Error("send_capi_event.eventName must be Purchase or Lead");
      optionalString(config.value, "send_capi_event.value");
      optionalString(config.currency, "send_capi_event.currency");
      if (strict && config.eventName === "Purchase" && !String(config.value ?? "").trim()) throw new Error("send_capi_event.value is required for Purchase");
      return;
    case "create_order":
      requireNonEmptyString(config.value, "create_order.value", strict);
      optionalString(config.currency, "create_order.currency");
      optionalString(config.note, "create_order.note");
      return;
    case "ask_question": {
      requireNonEmptyString(config.text, "ask_question.text", strict);
      if ((config.text as string).length > 2000) throw new Error("ask_question.text is too long (max 2000)");
      if (!QUESTION_TYPES.includes(config.type as QuestionType)) throw new Error(`ask_question.type must be one of ${QUESTION_TYPES.join(", ")}`);
      if (config.type === "choice") {
        if (!Array.isArray(config.options) || config.options.some((o) => typeof o !== "string")) throw new Error("ask_question.options must be a list of strings");
        if (config.options.length > MAX_CHOICE_OPTIONS) throw new Error(`ask_question allows at most ${MAX_CHOICE_OPTIONS} options`);
        if (config.options.some((o) => (o as string).length > MAX_CHOICE_LENGTH)) throw new Error(`ask_question options are at most ${MAX_CHOICE_LENGTH} characters`);
        if (strict && (config.options.length < 2 || config.options.some((o) => !(o as string).trim()))) throw new Error("ask_question needs at least two filled-in options");
      }
      for (const k of ["min", "max"] as const) {
        if (config[k] !== undefined && config[k] !== null && (typeof config[k] !== "number" || !Number.isFinite(config[k]))) throw new Error(`ask_question.${k} must be a number`);
      }
      if (config.saveTo !== undefined && config.saveTo !== null) {
        if (!isObject(config.saveTo) || (config.saveTo.kind !== "field" && config.saveTo.kind !== "var")) throw new Error("ask_question.saveTo.kind must be field or var");
        const key = requireNonEmptyString(config.saveTo.key, "ask_question.saveTo.key", strict);
        if (config.saveTo.kind === "var" && key) requireVarName(key, "ask_question.saveTo.key", strict);
      }
      if (
        typeof config.timeoutMinutes !== "number" ||
        !Number.isFinite(config.timeoutMinutes) ||
        config.timeoutMinutes < 1 ||
        config.timeoutMinutes > MAX_QUESTION_TIMEOUT_MINUTES
      ) {
        throw new Error(`ask_question.timeoutMinutes must be 1..${MAX_QUESTION_TIMEOUT_MINUTES}`);
      }
      return;
    }
  }
}

function checkEdge(id: string, key: string, v: unknown): void {
  if (v !== undefined && v !== null && typeof v !== "string") throw new Error(`step ${id}.${key} must be a string`);
}

export function validateStepGraph(value: unknown, opts?: { strict?: boolean }): StepGraph {
  const strict = opts?.strict ?? true;
  if (!isObject(value)) throw new Error("Workflow steps must be an object");
  const { entry, steps } = value as { entry?: unknown; steps?: unknown };

  if (entry !== null && typeof entry !== "string") {
    throw new Error("Workflow steps.entry must be a string or null");
  }
  if (!isObject(steps)) throw new Error("Workflow steps.steps must be an object");
  if (Object.keys(steps).length > MAX_STEPS) throw new Error(`A workflow can have at most ${MAX_STEPS} steps`);

  const validated: Record<string, Step> = {};
  for (const [id, raw] of Object.entries(steps)) {
    if (!isObject(raw)) throw new Error(`step ${id} must be an object`);
    if (raw.id !== id) throw new Error(`step ${id} has a mismatched id field`);
    if (!STEP_TYPES.includes(raw.type as (typeof STEP_TYPES)[number])) {
      throw new Error(`step ${id} has an unknown step type: ${String(raw.type)}`);
    }
    validateConfig(raw.type as Step["type"], raw.config, strict);
    checkEdge(id, "next", raw.next);
    checkEdge(id, "onFailure", raw.onFailure);
    checkEdge(id, "onTimeout", raw.onTimeout);
    if (raw.failureBranch !== undefined && typeof raw.failureBranch !== "boolean") throw new Error(`step ${id}.failureBranch must be a boolean`);
    if (raw.type === "condition" || raw.type === "ai_condition" || raw.type === "branch") {
      checkEdge(id, "thenNext", raw.thenNext);
      checkEdge(id, "elseNext", raw.elseNext);
    }
    if (raw.type === "branch" && raw.branchNext !== undefined) {
      if (!isObject(raw.branchNext)) throw new Error(`step ${id}.branchNext must be an object`);
      for (const [k, v] of Object.entries(raw.branchNext)) checkEdge(id, `branchNext.${k}`, v);
    }
    validated[id] = raw as unknown as Step;
  }

  if (entry !== null && !(entry in validated)) {
    throw new Error(`Workflow steps.entry "${entry}" not found in steps`);
  }

  if (strict) {
    for (const step of Object.values(validated)) {
      for (const e of edgesOf(step)) {
        if (e.to && !(e.to in validated)) throw new Error(`step ${step.id} points at a missing step "${e.to}"`);
      }
      if (step.type === "jump_to" && !(step.config.stepId in validated)) {
        throw new Error(`step ${step.id} jumps to a missing step "${step.config.stepId}"`);
      }
    }
  }

  return { entry: entry as string | null, steps: validated };
}
