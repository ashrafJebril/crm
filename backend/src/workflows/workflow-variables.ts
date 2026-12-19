export interface RunContext {
  trigger: Record<string, unknown>;
  steps: Record<string, unknown>;
  /** Parity: run variables ({{vars.x}}) — webhook mappings, ask_question answers, http_request mappings. */
  vars?: Record<string, unknown>;
  /** Parity: engine bookkeeping (jump counters). Not meant for templates. */
  meta?: { jumps?: Record<string, number> };
}

export function getByPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, key) => {
    if (acc && typeof acc === "object" && key in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

const CONTEXT_ROOTS = new Set(["trigger", "steps", "vars", "meta"]);

const VARIABLE_PATTERN = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

export function resolveVariables(template: string, context: RunContext): string {
  return template.replace(VARIABLE_PATTERN, (_match, path: string) => {
    let value = getByPath(context, path);
    // respond.io-style shorthand: {{contact.name}} / {{conversation.id}} read
    // from the trigger payload when the path has no known root.
    if (value === undefined && !CONTEXT_ROOTS.has(path.split(".")[0])) {
      value = getByPath(context.trigger, path);
    }
    if (value === undefined || value === null) return "";
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  });
}

/** A run variable name: letters, digits, underscore; ≤30 chars, not starting with a digit. */
export const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,29}$/;
