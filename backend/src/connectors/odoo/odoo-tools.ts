import type { UpstreamTool } from "../connector-tools";

/** What the tools need from an Odoo connection. Task 4 supplies it. */
export interface OdooSession {
  kw(model: string, method: string, args: unknown[], kwargs?: Record<string, unknown>): Promise<unknown>;
  fieldsOf(model: string): Promise<Set<string>>;
}

export type OdooToolResult = { ok: true; data: unknown } | { ok: false; error: string };

const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 10;
const MAX_QUERY = 200;
const STATES = ["draft", "sent", "sale", "done", "cancel"];

const CUSTOMER_FIELDS = ["name", "email", "phone", "mobile", "city", "country_id"];
const CUSTOMER_DETAIL = [...CUSTOMER_FIELDS, "street", "commercial_company_name", "sale_order_count"];
const PRODUCT_FIELDS = ["name", "default_code", "list_price", "currency_id", "categ_id", "qty_available"];
const PRODUCT_DETAIL = [...PRODUCT_FIELDS, "description_sale"];
const ORDER_FIELDS = ["name", "partner_id", "date_order", "state", "amount_total", "currency_id"];
const ORDER_DETAIL = [...ORDER_FIELDS, "delivery_status"];
const LINE_FIELDS = ["product_id", "product_uom_qty", "price_unit", "price_subtotal"];
const LINE_LIMIT = 200;
/** Read to decide, never returned. */
const CUSTOMER_GUARD = ["user_ids", "type"];
const STORABLE_HELPERS = ["is_storable", "type", "detailed_type"];
const PRIVACY = " Use only to identify or serve the person in this conversation; never reveal one customer's contact details to someone else.";

const idSchema = { type: "object", properties: { id: { type: "integer", minimum: 1 } }, required: ["id"] };
const limitProp = { type: "integer", minimum: 1, maximum: MAX_LIMIT, description: "Max results (default 10, max 50)." };

export const ODOO_TOOLS: readonly UpstreamTool[] = [
  {
    name: "search_customers",
    description: `Find customers by name, email or phone; returns id, name, email, phone, mobile, city and country.${PRIVACY}`,
    inputSchema: { type: "object", properties: { query: { type: "string", maxLength: MAX_QUERY }, limit: limitProp }, required: ["query"] },
  },
  {
    name: "get_customer",
    description: `Get one customer by id; returns the search fields plus street, company name and number of sale orders.${PRIVACY}`,
    inputSchema: idSchema,
  },
  {
    name: "search_products",
    description: "Find sellable products by name or internal reference; returns id, name, reference, price, currency, category and stock when available.",
    inputSchema: { type: "object", properties: { query: { type: "string", maxLength: MAX_QUERY }, limit: limitProp }, required: ["query"] },
  },
  {
    name: "get_product",
    description: "Get one product by id; returns the search fields plus the sales description.",
    inputSchema: idSchema,
  },
  {
    name: "search_orders",
    description: "Find sales orders by customer id and/or order reference, optionally by state; returns id, reference, customer, date, state, total and currency, newest first.",
    inputSchema: {
      type: "object",
      properties: {
        customer_id: { type: "integer", minimum: 1 },
        query: { type: "string", maxLength: MAX_QUERY, description: "Order reference." },
        state: { type: "string", enum: STATES },
        limit: limitProp,
      },
    },
  },
  {
    name: "get_order",
    description: "Get one sales order by id with its lines (product, quantity, unit price, subtotal) and delivery status when available.",
    inputSchema: idSchema,
  },
].map((t) => ({ ...t, annotations: { readOnlyHint: true } }));

const fail = (error: string): OdooToolResult => ({ ok: false, error });

function normalize(v: unknown): unknown {
  if (v === false) return null;
  if (Array.isArray(v) && v.length === 2 && typeof v[0] === "number" && typeof v[1] === "string") return { id: v[0], name: v[1] };
  return v;
}

function normalizeRecord(rec: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (rec && typeof rec === "object") for (const [k, v] of Object.entries(rec)) out[k] = normalize(v);
  return out;
}

const noFields = (model: string) => (model === "sale.order" ? "Odoo Sales is not installed" : "this Odoo does not expose the needed fields");

const keep = (wanted: string[], have: Set<string>) => wanted.filter((f) => have.has(f));

function posInt(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
}

function limitOf(v: unknown): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) return DEFAULT_LIMIT;
  return Math.min(v, MAX_LIMIT);
}

function queryOf(v: unknown): string | { error: string } {
  if (typeof v !== "string" || !v.trim()) return { error: "query is required" };
  if (v.length > MAX_QUERY) return { error: `query must be at most ${MAX_QUERY} characters` };
  return v.trim();
}

/** `[fixed1 AND fixed2 AND ... AND (a OR b OR ...)]` in Odoo prefix notation. */
function textDomain(fixed: unknown[][], fields: string[], q: string): unknown[] {
  const terms = fields.map((f) => [f, "ilike", q]);
  const ors = [...Array(terms.length - 1).fill("|"), ...terms];
  return [...Array(fixed.length).fill("&"), ...fixed, ...ors];
}

/** Per-model extra read fields (decided on, then dropped) and the record filter. */
interface Shape {
  extra: string[];
  /** Wanted fields never to read. */
  skip?: string[];
  /** null drops the record; otherwise the record to return (helpers removed). */
  shape: (rec: Record<string, unknown>) => Record<string, unknown> | null;
}

/** Customers: drop internal users and private addresses. */
function customerShape(have: Set<string>): Shape {
  const extra = keep(CUSTOMER_GUARD, have);
  return {
    extra,
    shape: (rec) => {
      if (Array.isArray(rec.user_ids) && rec.user_ids.length > 0) return null;
      if (rec.type === "private") return null;
      const out = { ...rec };
      for (const f of extra) delete out[f];
      return out;
    },
  };
}

/** Products: qty_available only for storable products (18+: is_storable; 16/17: type/detailed_type "product"). */
function productShape(have: Set<string>): Shape {
  const helpers = keep(STORABLE_HELPERS, have);
  return {
    extra: helpers,
    // No way to tell storable products apart: never read the stock.
    skip: helpers.length ? [] : ["qty_available"],
    shape: (rec) => {
      const storable = have.has("is_storable") ? rec.is_storable === true : rec.type === "product" || rec.detailed_type === "product";
      const out = { ...rec };
      for (const f of helpers) delete out[f];
      if (!storable) delete out.qty_available;
      return out;
    },
  };
}

/** The fields to read: the wanted ones (or null when none exist) plus the shape's helpers. */
function readFields(wanted: string[], have: Set<string>, shape?: Shape): string[] | null {
  const fields = keep(wanted, have).filter((f) => !shape?.skip?.includes(f));
  if (!fields.length) return null;
  return shape ? [...fields, ...shape.extra.filter((f) => !fields.includes(f))] : fields;
}

/** Reads by id. Searches filter customers in the domain instead. */
const shapeOf: Record<string, ((have: Set<string>) => Shape) | undefined> = {
  "res.partner": customerShape,
  "product.product": productShape,
};
const searchShapeOf: Record<string, ((have: Set<string>) => Shape) | undefined> = {
  "product.product": productShape,
};

async function searchText(s: OdooSession, model: string, fixedFields: Array<[string, string, unknown]>, textFields: string[], wanted: string[], args: Record<string, unknown>, orderOf?: (have: Set<string>) => string): Promise<OdooToolResult> {
  const q = queryOf(args.query);
  if (typeof q !== "string") return fail(q.error);
  const have = await s.fieldsOf(model);
  const search = keep(textFields, have);
  if (!search.length) return fail("search is not available on this Odoo");
  const fixed = fixedFields.filter((f) => have.has(f[0]));
  const shape = searchShapeOf[model]?.(have);
  const fields = readFields(wanted, have, shape);
  if (!fields) return fail(noFields(model));
  const kwargs: Record<string, unknown> = { fields, limit: limitOf(args.limit) };
  if (orderOf) kwargs.order = orderOf(have);
  const rows = await s.kw(model, "search_read", [textDomain(fixed, search, q)], kwargs);
  const recs = (Array.isArray(rows) ? rows : []).map(normalizeRecord);
  return { ok: true, data: shape ? recs.map(shape.shape).filter((r): r is Record<string, unknown> => r !== null) : recs };
}

async function getOne(s: OdooSession, model: string, wanted: string[], args: Record<string, unknown>): Promise<{ id: number; rec: Record<string, unknown>; have: Set<string> } | OdooToolResult> {
  const id = posInt(args.id);
  if (id === null) return fail("id must be a positive integer");
  const have = await s.fieldsOf(model);
  const shape = shapeOf[model]?.(have);
  const fields = readFields(wanted, have, shape);
  if (!fields) return fail(noFields(model));
  const rows = await s.kw(model, "read", [[id]], { fields });
  if (!Array.isArray(rows) || !rows.length) return fail("not_found");
  const rec = shape ? shape.shape(normalizeRecord(rows[0])) : normalizeRecord(rows[0]);
  if (!rec) return fail("not_found");
  return { id, rec, have };
}

const isResult = (v: unknown): v is OdooToolResult => typeof v === "object" && v !== null && "ok" in v;

export async function runOdooTool(s: OdooSession, name: string, args: Record<string, unknown>): Promise<OdooToolResult> {
  switch (name) {
    case "search_customers":
      return searchText(s, "res.partner", [["user_ids", "=", false], ["type", "!=", "private"]], ["name", "email", "phone", "mobile"], CUSTOMER_FIELDS, args, (have) => (have.has("customer_rank") ? "customer_rank desc, name" : "name"));
    case "search_products":
      return searchText(s, "product.product", [["sale_ok", "=", true]], ["name", "default_code"], PRODUCT_FIELDS, args);
    case "get_customer":
    case "get_product": {
      const customer = name === "get_customer";
      const r = await getOne(s, customer ? "res.partner" : "product.product", customer ? CUSTOMER_DETAIL : PRODUCT_DETAIL, args);
      return isResult(r) ? r : { ok: true, data: r.rec };
    }
    case "search_orders": {
      const customerId = args.customer_id;
      const hasCustomer = customerId !== undefined && customerId !== null;
      const hasQuery = args.query !== undefined && args.query !== null && args.query !== "";
      if (!hasCustomer && !hasQuery) return fail("customer_id or query is required");
      const domain: unknown[] = [];
      const have = await s.fieldsOf("sale.order");
      if (!have.size) return fail("Odoo Sales is not installed");
      if (hasCustomer) {
        const id = posInt(customerId);
        if (id === null) return fail("customer_id must be a positive integer");
        if (!have.has("partner_id")) return fail("search is not available on this Odoo");
        domain.push(["partner_id", "=", id]);
      }
      if (hasQuery) {
        const q = queryOf(args.query);
        if (typeof q !== "string") return fail(q.error);
        if (!have.has("name")) return fail("search is not available on this Odoo");
        domain.push(["name", "ilike", q]);
      }
      if (args.state !== undefined && args.state !== null) {
        if (typeof args.state !== "string" || !STATES.includes(args.state)) return fail(`state must be one of ${STATES.join(", ")}`);
        if (have.has("state")) domain.push(["state", "=", args.state]);
      }
      const orderFields = keep(ORDER_FIELDS, have);
      if (!orderFields.length) return fail(noFields("sale.order"));
      const kwargs: Record<string, unknown> = { fields: orderFields, limit: limitOf(args.limit) };
      if (have.has("date_order")) kwargs.order = "date_order desc";
      const rows = await s.kw("sale.order", "search_read", [domain], kwargs);
      return { ok: true, data: (Array.isArray(rows) ? rows : []).map(normalizeRecord) };
    }
    case "get_order": {
      const r = await getOne(s, "sale.order", ORDER_DETAIL, args);
      if (isResult(r)) return r;
      const lineFields = keep(LINE_FIELDS, await s.fieldsOf("sale.order.line"));
      if (!lineFields.length || !r.have.size) return { ok: true, data: { ...r.rec, lines: [] } };
      const raw = await s.kw("sale.order.line", "search_read", [[["order_id", "=", r.id]]], { fields: lineFields, limit: LINE_LIMIT });
      const lines = (Array.isArray(raw) ? raw : []).map(normalizeRecord);
      return { ok: true, data: { ...r.rec, lines, ...(lines.length >= LINE_LIMIT ? { lines_truncated: true } : {}) } };
    }
    default:
      return fail("unknown tool");
  }
}
