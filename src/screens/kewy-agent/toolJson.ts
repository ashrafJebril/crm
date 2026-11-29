/**
 * The optional JSON boxes of "Add tool": headers, a body template and what each
 * parameter means. Empty means "not set". Anything else must be a JSON object;
 * headers and parameter descriptions also need text values.
 */
export type JsonField = "headers" | "body_template" | "param_descriptions";

export type ParsedToolJson =
  | { ok: true; headers?: Record<string, string>; body_template?: Record<string, unknown>; param_descriptions?: Record<string, string> }
  | { ok: false; field: JsonField };

function parseObject(raw: string): Record<string, unknown> | null | undefined {
  if (!raw.trim()) return undefined;
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function allText(o: Record<string, unknown>): o is Record<string, string> {
  return Object.values(o).every((v) => typeof v === "string");
}

export function parseToolJson(raw: Record<JsonField, string>): ParsedToolJson {
  const headers = parseObject(raw.headers);
  if (headers === null || (headers && !allText(headers))) return { ok: false, field: "headers" };
  const body = parseObject(raw.body_template);
  if (body === null) return { ok: false, field: "body_template" };
  const params = parseObject(raw.param_descriptions);
  if (params === null || (params && !allText(params))) return { ok: false, field: "param_descriptions" };
  return {
    ok: true,
    ...(headers ? { headers } : {}),
    ...(body ? { body_template: body } : {}),
    ...(params ? { param_descriptions: params } : {}),
  };
}

/** One header line in edit mode. `saved` rows exist in l; their value is never shown. */
export interface HeaderRow {
  name: string;
  value: string;
  saved: boolean;
}

export function headerRowsFromNames(names: string[]): HeaderRow[] {
  return names.map((name) => ({ name, value: "", saved: true }));
}

export interface EditToolFields {
  name: string;
  description: string;
  method: string;
  url_template: string;
}

export interface EditToolBody extends EditToolFields {
  headers: Record<string, string | null>;
  body_template: Record<string, unknown> | null;
  param_descriptions: Record<string, string>;
}

/**
 * The PATCH body for "Edit tool". Headers are the full set the tool should have
 * afterwards: a blank value on a saved header is null (keep the saved value), a
 * typed value is a string, and a removed row is simply absent. An empty body
 * template clears it (null); empty parameter descriptions become {}.
 */
export function buildEditBody(
  fields: EditToolFields,
  json: Pick<Record<JsonField, string>, "body_template" | "param_descriptions">,
  headerRows: HeaderRow[],
): { ok: true; body: EditToolBody } | { ok: false; field: JsonField } {
  const parsed = parseToolJson({ headers: "", ...json });
  if (!parsed.ok) return { ok: false, field: parsed.field };
  const headers: Record<string, string | null> = {};
  for (const row of headerRows) {
    const name = row.name.trim();
    if (!name) continue;
    headers[name] = row.saved && row.value === "" ? null : row.value;
  }
  return {
    ok: true,
    body: {
      ...fields,
      headers,
      body_template: parsed.body_template ?? null,
      param_descriptions: parsed.param_descriptions ?? {},
    },
  };
}
