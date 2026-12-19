/**
 * respond.io parity: which contact/conversation a trigger is about, trigger
 * config matching for every trigger type, and validation of triggerConfig
 * and workflow settings. Pure functions (no I/O).
 */
import {
  BranchCondition,
  ConditionGroup,
  matchPayloadConditions,
  PayloadCondition,
  validateGroup,
  validatePayloadConditions,
} from "./workflow-branch";
import { getByPath, VAR_NAME } from "./workflow-variables";

export interface RunSubjects {
  contactId: string | null;
  conversationId: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/**
 * The contact and conversation of a trigger payload: `contact.id`,
 * `conversation.id` / `conversation.contactId`, a flat `contactId` /
 * `conversationId`, and the ticket / appointment / order payloads.
 */
export function deriveRunSubjects(payload: Record<string, unknown> | null | undefined): RunSubjects {
  const p = (payload ?? {}) as Record<string, any>;
  const contactId =
    str(p.contact?.id) ??
    str(p.conversation?.contactId) ??
    str(p.ticket?.contactId) ??
    str(p.ticket?.contact?.id) ??
    str(p.appointment?.contactId) ??
    str(p.order?.contactId) ??
    str(p.contactId);
  const conversationId =
    str(p.conversation?.id) ?? str(p.conversationId) ?? str(p.ticket?.conversationId) ?? str(p.order?.conversationId);
  return { contactId, conversationId };
}

// ── trigger config ────────────────────────────────────────────────────────────

const lower = (v: unknown): string => (v === undefined || v === null ? "" : String(v)).trim().toLowerCase();
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map(lower) : []);
/** Empty filter = everything matches. */
const inFilter = (filter: unknown, value: unknown): boolean => {
  const f = list(filter);
  return f.length === 0 || f.includes(lower(value));
};

/** A category on a conversation_closed payload may be a string or {name}. */
function categoryName(payload: Record<string, any>): string | null {
  const c = payload.category;
  if (typeof c === "string") return c;
  if (c && typeof c === "object" && typeof c.name === "string") return c.name;
  return null;
}

/**
 * Whether a workflow's triggerConfig accepts this event payload. Unknown keys
 * are ignored; generic `conditions` (≤10, all/any) apply to every trigger.
 */
export function matchesTriggerConfig(
  workflow: { id?: string; triggerType: string; triggerConfig: unknown },
  payload: Record<string, unknown>,
): boolean {
  const cfg = (workflow.triggerConfig ?? {}) as Record<string, any>;
  const p = payload as Record<string, any>;
  switch (workflow.triggerType) {
    case "ticket_stage_changed":
      if (cfg.stageId && p.ticket?.stageId !== cfg.stageId) return false;
      break;
    case "conversation_opened":
      if (!inFilter(cfg.sources, p.source)) return false;
      break;
    case "conversation_closed":
      if (!inFilter(cfg.sources, p.source)) return false;
      if (list(cfg.categoryNames).length && !inFilter(cfg.categoryNames, categoryName(p))) return false;
      break;
    case "contact_tag_updated": {
      if (cfg.action && cfg.action !== "any" && p.action !== cfg.action) return false;
      const tag = typeof p.tag === "string" ? p.tag : p.tag?.name;
      if (!inFilter(cfg.tags, tag)) return false;
      break;
    }
    case "contact_field_updated":
      if (!inFilter(cfg.fields, p.field)) return false;
      break;
    case "lifecycle_updated": {
      const to = p.to ?? null;
      if (to === null) {
        if (cfg.includeCleared !== true) return false;
      } else if (!inFilter(cfg.stages, to)) {
        return false;
      }
      break;
    }
    case "click_to_chat_ad":
      if (!inFilter(cfg.adIds, p.ad?.id)) return false;
      break;
    case "order_created": {
      const min = typeof cfg.minValue === "number" ? cfg.minValue : Number(cfg.minValue);
      if (cfg.minValue !== undefined && cfg.minValue !== null && cfg.minValue !== "" && Number.isFinite(min)) {
        const v = Number(p.order?.value);
        if (!Number.isFinite(v) || v < min) return false;
      }
      break;
    }
    case "message_received": {
      if (!inFilter(cfg.channels, p.conversation?.channel)) return false;
      const kws = list(cfg.keywords);
      if (kws.length) {
        const body = lower(p.message?.body);
        if (!kws.some((k) => body.includes(k))) return false;
      }
      break;
    }
    case "manual":
      // Started only by trigger_workflow / the API / the AI, for one workflow.
      if (!workflow.id || p.workflowId !== workflow.id) return false;
      break;
    case "shortcut":
      if (!workflow.id || p.shortcut?.id !== workflow.id) return false;
      break;
  }
  return matchPayloadConditions(cfg.conditions as PayloadCondition[] | undefined, cfg.conditionsMatch, payload);
}

// ── webhook trigger ───────────────────────────────────────────────────────────

export interface WebhookIdentifier {
  type: "id" | "email" | "phone";
  path: string;
}

/** `$.a.b`, `a.b` or `body.a.b` → the value in the webhook body. */
export function readBodyPath(body: unknown, path: string): unknown {
  const clean = path.trim().replace(/^\$\.?/, "").replace(/^body\./, "");
  if (!clean) return body;
  // a[0].b → a.0.b
  return getByPath(body, clean.replace(/\[(\d+)\]/g, ".$1"));
}

/** Webhook variable mappings → {var: value} (≤10). */
export function mapWebhookVariables(body: unknown, mappings: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!Array.isArray(mappings)) return out;
  for (const m of mappings.slice(0, 10)) {
    if (!m || typeof m !== "object") continue;
    const { path, var: name } = m as { path?: unknown; var?: unknown };
    if (typeof path !== "string" || typeof name !== "string" || !VAR_NAME.test(name)) continue;
    const v = readBodyPath(body, path);
    if (v !== undefined) out[name] = v;
  }
  return out;
}

// ── validation ────────────────────────────────────────────────────────────────

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const STRING_LIST_KEYS = ["sources", "categoryNames", "tags", "fields", "stages", "adIds", "channels", "keywords"];

/** Shape checks for triggerConfig (the values are matched leniently). Throws. */
export function validateTriggerConfig(triggerType: string, raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (!isObject(raw)) throw new Error("triggerConfig must be an object");
  for (const k of STRING_LIST_KEYS) {
    if (raw[k] !== undefined && (!Array.isArray(raw[k]) || (raw[k] as unknown[]).some((x) => typeof x !== "string"))) {
      throw new Error(`triggerConfig.${k} must be a list of strings`);
    }
  }
  if (raw.action !== undefined && !["added", "removed", "any"].includes(raw.action as string)) {
    throw new Error("triggerConfig.action must be added, removed or any");
  }
  if (raw.includeCleared !== undefined && typeof raw.includeCleared !== "boolean") throw new Error("triggerConfig.includeCleared must be a boolean");
  if (raw.minValue !== undefined && raw.minValue !== null && raw.minValue !== "" && !Number.isFinite(Number(raw.minValue))) {
    throw new Error("triggerConfig.minValue must be a number");
  }
  if (raw.conditions !== undefined) validatePayloadConditions(raw.conditions, "triggerConfig.conditions");
  if (raw.conditionsMatch !== undefined && raw.conditionsMatch !== "all" && raw.conditionsMatch !== "any") {
    throw new Error("triggerConfig.conditionsMatch must be all or any");
  }
  if (triggerType === "webhook") {
    if (raw.identifier !== undefined && raw.identifier !== null) {
      const id = raw.identifier;
      if (!isObject(id) || !["id", "email", "phone"].includes(id.type as string)) throw new Error("triggerConfig.identifier.type must be id, email or phone");
      if (typeof id.path !== "string" || !id.path.trim() || id.path.length > 500) throw new Error("triggerConfig.identifier.path is required (≤500 chars)");
    }
    if (raw.variables !== undefined) {
      if (!Array.isArray(raw.variables) || raw.variables.length > 10) throw new Error("triggerConfig.variables allows at most 10 mappings");
      raw.variables.forEach((m, i) => {
        if (!isObject(m) || typeof m.path !== "string" || !m.path.trim() || m.path.length > 500) throw new Error(`triggerConfig.variables[${i}].path is required (≤500 chars)`);
        if (typeof m.var !== "string" || !VAR_NAME.test(m.var)) throw new Error(`triggerConfig.variables[${i}].var must be a variable name (≤30)`);
      });
    }
  }
  return raw;
}

export interface WorkflowSettings {
  allowManualStop?: boolean;
  oncePerContact?: boolean;
  exitConditions?: ConditionGroup | null;
}

export function validateSettings(raw: unknown): WorkflowSettings {
  if (raw === undefined || raw === null) return {};
  if (!isObject(raw)) throw new Error("settings must be an object");
  for (const k of ["allowManualStop", "oncePerContact"]) {
    if (raw[k] !== undefined && typeof raw[k] !== "boolean") throw new Error(`settings.${k} must be a boolean`);
  }
  if (raw.exitConditions !== undefined && raw.exitConditions !== null) validateGroup(raw.exitConditions, "settings.exitConditions");
  return raw as WorkflowSettings;
}

export function readSettings(raw: unknown): WorkflowSettings {
  return isObject(raw) ? (raw as WorkflowSettings) : {};
}

export function exitConditionsOf(settings: WorkflowSettings): BranchCondition[] | null {
  const g = settings.exitConditions;
  return g && Array.isArray(g.conditions) && g.conditions.length ? g.conditions : null;
}
