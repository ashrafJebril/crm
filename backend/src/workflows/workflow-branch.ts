/**
 * respond.io parity: the multi-branch condition model, shared by the `branch`
 * step, workflow exit conditions (settings.exitConditions) and generic trigger
 * conditions (triggerConfig.conditions, which read payload paths only).
 *
 * A condition reads LIVE contact/conversation data through `BranchFacts`
 * (loaded by WorkflowFactsService), not only the trigger payload. Everything
 * here is pure: the facts are loaded before evaluation.
 *
 * Text comparisons are case-insensitive and trimmed (Arabic has no case; it
 * spares "VIP" vs "vip" surprises on tags and fields).
 */
import { getByPath } from "./workflow-variables";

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
  /** `field`: a standard contact field (name, firstName, lastName, email, phone, industry, source, value, lifecycle, createdAt) or a custom field key. */
  "contact_field",
  /** has_any / has_all / has_none (value: string[]); exists / not_exists (any tag). */
  "tag",
  /** The contact's lifecycle stage key (equals / not_equals / has_any / has_none / exists / not_exists). */
  "lifecycle",
  /** `field`: a context path — `vars.x`, `steps.<id>.<key>` or `trigger.<path>`. */
  "variable",
  /** value: "assigned" | "unassigned" | "online" | "offline" | a user id. */
  "assignee",
  /** The channel of the last conversation the contact wrote in (whatsapp, instagram…). */
  "last_channel",
  /** Time since the last incoming message, in `unit` (gt / lt / between / exists / not_exists). */
  "last_incoming",
  /** Time since the last outgoing message (staff, AI or workflow), in `unit`. */
  "last_outgoing",
  /** value: "open" | "closed" | "snoozed". */
  "conversation_status",
] as const;
export type ConditionCategory = (typeof CONDITION_CATEGORIES)[number];

export const TIME_UNITS = ["minutes", "hours", "days"] as const;
export type TimeUnit = (typeof TIME_UNITS)[number];

export interface BranchCondition {
  category: ConditionCategory;
  field?: string;
  operator: BranchOperator;
  value?: string | number | boolean | string[] | null;
  /** Upper bound for `between`. */
  value2?: string | number | null;
  /** last_incoming / last_outgoing. Default minutes. */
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

/** A generic trigger condition over a payload path. */
export interface PayloadCondition {
  path: string;
  operator: BranchOperator;
  value?: string | number | boolean | string[] | null;
  value2?: string | number | null;
}

export const MAX_BRANCHES = 9;
export const MAX_CONDITIONS = 10;

/** Live data a condition may read. Missing pieces are null (nothing to read). */
export interface BranchFacts {
  /** The run context ({trigger, steps, vars}). */
  context: Record<string, unknown>;
  contact: {
    /** Standard fields plus custom fields by key (custom wins only when no standard field has the key). */
    fields: Record<string, unknown>;
    tags: string[];
    lifecycle: string | null;
  } | null;
  conversation: {
    status: "open" | "closed" | "snoozed";
    assigneeId: string | null;
    assigneeOnline: boolean;
    channel: string | null;
    lastIncomingAt: Date | null;
    lastOutgoingAt: Date | null;
  } | null;
  /** Channel of the contact's last interacted conversation. */
  lastChannel: string | null;
  now: Date;
}

// ── validation ────────────────────────────────────────────────────────────────

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const NEEDS_NO_VALUE: BranchOperator[] = ["exists", "not_exists"];

export function validateCondition(raw: unknown, label: string): BranchCondition {
  if (!isObject(raw)) throw new Error(`${label} must be an object`);
  if (!CONDITION_CATEGORIES.includes(raw.category as ConditionCategory)) {
    throw new Error(`${label}.category must be one of ${CONDITION_CATEGORIES.join(", ")}`);
  }
  if (!BRANCH_OPERATORS.includes(raw.operator as BranchOperator)) {
    throw new Error(`${label}.operator must be one of ${BRANCH_OPERATORS.join(", ")}`);
  }
  if ((raw.category === "contact_field" || raw.category === "variable") && (typeof raw.field !== "string" || !raw.field.trim())) {
    throw new Error(`${label}.field is required`);
  }
  if (raw.unit !== undefined && !TIME_UNITS.includes(raw.unit as TimeUnit)) {
    throw new Error(`${label}.unit must be one of ${TIME_UNITS.join(", ")}`);
  }
  const op = raw.operator as BranchOperator;
  if (op === "has_any" || op === "has_all" || op === "has_none") {
    if (!Array.isArray(raw.value) || raw.value.some((x) => typeof x !== "string")) {
      throw new Error(`${label}.value must be a list for ${op}`);
    }
  } else if (op === "between") {
    if (raw.value === undefined || raw.value === null || raw.value2 === undefined || raw.value2 === null) {
      throw new Error(`${label} between needs value and value2`);
    }
  } else if (!NEEDS_NO_VALUE.includes(op) && raw.category !== "conversation_status" && (raw.value === undefined || raw.value === null)) {
    throw new Error(`${label}.value is required`);
  }
  return raw as unknown as BranchCondition;
}

export function validateGroup(raw: unknown, label: string): ConditionGroup {
  if (!isObject(raw)) throw new Error(`${label} must be an object`);
  if (raw.match !== "all" && raw.match !== "any") throw new Error(`${label}.match must be all or any`);
  if (!Array.isArray(raw.conditions)) throw new Error(`${label}.conditions must be a list`);
  if (raw.conditions.length > MAX_CONDITIONS) throw new Error(`${label} allows at most ${MAX_CONDITIONS} conditions`);
  raw.conditions.forEach((c, i) => validateCondition(c, `${label}.conditions[${i}]`));
  return raw as unknown as ConditionGroup;
}

export function validatePayloadConditions(raw: unknown, label: string): PayloadCondition[] {
  if (!Array.isArray(raw)) throw new Error(`${label} must be a list`);
  if (raw.length > MAX_CONDITIONS) throw new Error(`${label} allows at most ${MAX_CONDITIONS} conditions`);
  raw.forEach((c, i) => {
    if (!isObject(c) || typeof c.path !== "string" || !c.path.trim()) throw new Error(`${label}[${i}].path is required`);
    if (!BRANCH_OPERATORS.includes(c.operator as BranchOperator)) throw new Error(`${label}[${i}].operator is invalid`);
  });
  return raw as PayloadCondition[];
}

// ── comparison primitives ─────────────────────────────────────────────────────

const norm = (v: unknown): string => (v === undefined || v === null ? "" : String(v)).trim().toLowerCase();

const isEmpty = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);

function toNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim()) {
    // Arabic-Indic digits → ASCII.
    const ascii = v.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
    const n = Number(ascii);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toTime(v: unknown): number | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.getTime();
  if (typeof v === "string" && v.trim()) {
    const t = Date.parse(v.trim());
    return Number.isNaN(t) ? null : t;
  }
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return null;
}

/** Orderable value: a number when both sides are numeric, else a timestamp. */
function ordered(a: unknown, b: unknown): [number, number] | null {
  const na = toNumber(a);
  const nb = toNumber(b);
  if (na !== null && nb !== null) return [na, nb];
  const ta = toTime(a);
  const tb = toTime(b);
  if (ta !== null && tb !== null) return [ta, tb];
  return null;
}

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(norm) : isEmpty(v) ? [] : [norm(v)]);

/**
 * Compare an actual value with an operator. Arrays (tags, multi values) work
 * with equals/contains (membership) and has_any/has_all/has_none.
 */
export function compareValues(actual: unknown, operator: BranchOperator, value?: unknown, value2?: unknown): boolean {
  switch (operator) {
    case "exists":
      return !isEmpty(actual);
    case "not_exists":
      return isEmpty(actual);
    case "equals":
      if (Array.isArray(actual)) return asList(actual).includes(norm(value));
      if (typeof actual === "boolean" || typeof value === "boolean") return norm(actual) === norm(value);
      {
        const o = typeof actual === "number" || typeof value === "number" ? ordered(actual, value) : null;
        if (o) return o[0] === o[1];
      }
      return norm(actual) === norm(value);
    case "not_equals":
      return !compareValues(actual, "equals", value);
    case "contains":
      if (Array.isArray(actual)) return asList(actual).some((x) => x.includes(norm(value)));
      return norm(value) !== "" && norm(actual).includes(norm(value));
    case "not_contains":
      return !compareValues(actual, "contains", value);
    case "gt": {
      const o = ordered(actual, value);
      return !!o && o[0] > o[1];
    }
    case "lt": {
      const o = ordered(actual, value);
      return !!o && o[0] < o[1];
    }
    case "between": {
      const lo = ordered(actual, value);
      const hi = ordered(actual, value2);
      return !!lo && !!hi && lo[0] >= lo[1] && hi[0] <= hi[1];
    }
    case "before": {
      const a = toTime(actual);
      const b = toTime(value);
      return a !== null && b !== null && a < b;
    }
    case "after": {
      const a = toTime(actual);
      const b = toTime(value);
      return a !== null && b !== null && a > b;
    }
    case "has_any": {
      const have = asList(actual);
      return asList(value).some((v) => have.includes(v));
    }
    case "has_all": {
      const have = asList(actual);
      const want = asList(value);
      return want.length > 0 && want.every((v) => have.includes(v));
    }
    case "has_none": {
      const have = asList(actual);
      return !asList(value).some((v) => have.includes(v));
    }
  }
}

const UNIT_MS: Record<TimeUnit, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

/** Elapsed time since `at` in `unit`, or null when there is no such message. */
function elapsed(at: Date | null, now: Date, unit: TimeUnit = "minutes"): number | null {
  if (!at) return null;
  return (now.getTime() - at.getTime()) / UNIT_MS[unit];
}

/** The value a condition reads from the facts. */
export function readFact(cond: BranchCondition, facts: BranchFacts): unknown {
  switch (cond.category) {
    case "contact_field": {
      const key = cond.field ?? "";
      if (!facts.contact) return undefined;
      if (key === "lifecycle") return facts.contact.lifecycle;
      if (key === "tags") return facts.contact.tags;
      return facts.contact.fields[key] ?? facts.contact.fields[key.replace(/^custom:/, "")];
    }
    case "tag":
      return facts.contact?.tags ?? [];
    case "lifecycle":
      return facts.contact?.lifecycle ?? null;
    case "variable":
      return getByPath(facts.context, cond.field ?? "");
    case "assignee":
      return facts.conversation?.assigneeId ?? null;
    case "last_channel":
      return facts.lastChannel ?? facts.conversation?.channel ?? null;
    case "last_incoming":
      return elapsed(facts.conversation?.lastIncomingAt ?? null, facts.now, cond.unit);
    case "last_outgoing":
      return elapsed(facts.conversation?.lastOutgoingAt ?? null, facts.now, cond.unit);
    case "conversation_status":
      return facts.conversation?.status ?? null;
  }
}

export function evaluateBranchCondition(cond: BranchCondition, facts: BranchFacts): boolean {
  if (cond.category === "assignee") {
    const conv = facts.conversation;
    const want = norm(cond.value);
    let hit: boolean;
    if (want === "assigned") hit = !!conv?.assigneeId;
    else if (want === "unassigned") hit = !conv?.assigneeId;
    else if (want === "online") hit = !!conv?.assigneeId && conv.assigneeOnline;
    else if (want === "offline") hit = !!conv?.assigneeId && !conv.assigneeOnline;
    else if (cond.operator === "exists" || cond.operator === "not_exists") return compareValues(conv?.assigneeId ?? null, cond.operator);
    else hit = norm(conv?.assigneeId) === want;
    return cond.operator === "not_equals" ? !hit : hit;
  }
  if (cond.category === "conversation_status" && (cond.operator === "equals" || cond.operator === "not_equals")) {
    const hit = !!facts.conversation && facts.conversation.status === norm(cond.value);
    return cond.operator === "equals" ? hit : !hit;
  }
  return compareValues(readFact(cond, facts), cond.operator, cond.value, cond.value2);
}

export function evaluateGroup(group: ConditionGroup, facts: BranchFacts): boolean {
  if (!group.conditions.length) return group.match === "all";
  return group.match === "all"
    ? group.conditions.every((c) => evaluateBranchCondition(c, facts))
    : group.conditions.some((c) => evaluateBranchCondition(c, facts));
}

/** The first branch whose conditions hold (a branch with no conditions never matches), else null (Else). */
export function pickBranch(branches: BranchDef[], facts: BranchFacts): BranchDef | null {
  for (const b of branches) {
    if (b.conditions.length && evaluateGroup(b, facts)) return b;
  }
  return null;
}

/** Generic trigger conditions over the payload (empty = match). */
export function matchPayloadConditions(
  conditions: PayloadCondition[] | undefined,
  match: "all" | "any" | undefined,
  payload: Record<string, unknown>,
): boolean {
  if (!conditions || conditions.length === 0) return true;
  const test = (c: PayloadCondition) => compareValues(getByPath(payload, c.path.replace(/^\$\.?/, "").replace(/^trigger\./, "")), c.operator, c.value, c.value2);
  return match === "any" ? conditions.some(test) : conditions.every(test);
}

/** Which live facts a set of conditions needs (so unneeded lookups are skipped). */
export function factsNeeded(conditions: BranchCondition[]): { contact: boolean; conversation: boolean } {
  let contact = false;
  let conversation = false;
  for (const c of conditions) {
    if (c.category === "contact_field" || c.category === "tag" || c.category === "lifecycle") contact = true;
    if (["assignee", "last_channel", "last_incoming", "last_outgoing", "conversation_status"].includes(c.category)) conversation = true;
  }
  return { contact, conversation };
}
