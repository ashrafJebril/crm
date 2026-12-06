import { ODOO_TOOL_NAMES } from "../connector-catalog";
import { ODOO_TOOLS, OdooSession, runOdooTool } from "./odoo-tools";

const ALL = [
  "id", "name", "email", "phone", "mobile", "city", "country_id", "street", "commercial_company_name",
  "sale_order_count", "customer_rank", "default_code", "list_price", "currency_id", "categ_id",
  "qty_available", "description_sale", "sale_ok", "partner_id", "date_order", "state", "amount_total",
  "delivery_status", "product_id", "product_uom_qty", "price_unit", "price_subtotal", "order_id",
  "user_ids", "type", "is_storable",
];

const LINE_ALL = ["product_id", "product_uom_qty", "price_unit", "price_subtotal"];

type Call = { model: string; method: string; args: unknown[]; kwargs?: Record<string, unknown> };

function fake(opts: { missing?: string[]; results?: Record<string, unknown> } = {}) {
  const calls: Call[] = [];
  const fields = new Set(ALL.filter((f) => !(opts.missing ?? []).includes(f)));
  const s: OdooSession = {
    async kw(model, method, args, kwargs) {
      calls.push({ model, method, args, kwargs });
      return opts.results?.[`${model}.${method}`] ?? [];
    },
    async fieldsOf() {
      return fields;
    },
  };
  return { s, calls };
}

describe("odoo tools", () => {
  it("lists the six read-only tools", () => {
    expect(ODOO_TOOLS.map((t) => t.name)).toEqual([...ODOO_TOOL_NAMES]);
    for (const t of ODOO_TOOLS) {
      expect(t.annotations?.readOnlyHint).toBe(true);
      expect(t.description).toBeTruthy();
      expect(t.inputSchema).toBeTruthy();
    }
  });

  it("search_customers builds the domain", async () => {
    const { s, calls } = fake();
    const r = await runOdooTool(s, "search_customers", { query: "sara" });
    expect(r).toEqual({ ok: true, data: [] });
    expect(calls[0]).toEqual({
      model: "res.partner",
      method: "search_read",
      args: [["&", "&", ["user_ids", "=", false], ["type", "!=", "private"], "|", "|", "|", ["name", "ilike", "sara"], ["email", "ilike", "sara"], ["phone", "ilike", "sara"], ["mobile", "ilike", "sara"]]],
      kwargs: { fields: ["name", "email", "phone", "mobile", "city", "country_id"], limit: 10, order: "customer_rank desc, name" },
    });
  });

  it("skips missing fields in domain and fields", async () => {
    const { s, calls } = fake({ missing: ["mobile", "user_ids", "type"] });
    await runOdooTool(s, "search_customers", { query: "x" });
    expect(JSON.stringify(calls[0].args)).not.toContain("mobile");
    expect(calls[0].kwargs?.fields).not.toContain("mobile");
    expect(calls[0].args[0]).toEqual(["|", "|", ["name", "ilike", "x"], ["email", "ilike", "x"], ["phone", "ilike", "x"]]);
  });

  it("orders by name only when customer_rank is missing", async () => {
    const { s, calls } = fake({ missing: ["customer_rank"] });
    await runOdooTool(s, "search_customers", { query: "x" });
    expect(calls[0].kwargs?.order).toBe("name");
  });

  it("errors when no search field exists", async () => {
    const { s } = fake({ missing: ["name", "email", "phone", "mobile"] });
    expect(await runOdooTool(s, "search_customers", { query: "x" })).toEqual({ ok: false, error: "search is not available on this Odoo" });
  });

  it("clamps limit", async () => {
    const { s, calls } = fake();
    await runOdooTool(s, "search_customers", { query: "a", limit: 500 });
    await runOdooTool(s, "search_customers", { query: "a", limit: 0 });
    await runOdooTool(s, "search_customers", { query: "a", limit: "9" });
    await runOdooTool(s, "search_customers", { query: "a", limit: 7 });
    expect(calls.map((c) => c.kwargs?.limit)).toEqual([50, 10, 10, 7]);
  });

  it("get_customer reads and reports not_found", async () => {
    const { s, calls } = fake();
    expect(await runOdooTool(s, "get_customer", { id: 5 })).toEqual({ ok: false, error: "not_found" });
    expect(calls[0].method).toBe("read");
    expect(calls[0].args).toEqual([[5]]);
    expect(calls[0].kwargs?.fields).toEqual(["name", "email", "phone", "mobile", "city", "country_id", "street", "commercial_company_name", "sale_order_count", "user_ids", "type"]);
  });

  it("customer tools say to serve only the person in the conversation", () => {
    for (const n of ["search_customers", "get_customer"]) {
      const d = ODOO_TOOLS.find((t) => t.name === n)!.description!;
      expect(d).toMatch(/only to identify or serve the person in this conversation/);
      expect(d).toMatch(/never reveal one customer's contact details to someone else/);
    }
  });

  it("search_customers excludes internal users and private addresses only when the fields exist", async () => {
    const both = fake();
    await runOdooTool(both.s, "search_customers", { query: "x" });
    expect(both.calls[0].args[0]).toEqual(["&", "&", ["user_ids", "=", false], ["type", "!=", "private"], "|", "|", "|", ["name", "ilike", "x"], ["email", "ilike", "x"], ["phone", "ilike", "x"], ["mobile", "ilike", "x"]]);
    const noType = fake({ missing: ["type"] });
    await runOdooTool(noType.s, "search_customers", { query: "x" });
    expect(noType.calls[0].args[0]).toEqual(["&", ["user_ids", "=", false], "|", "|", "|", ["name", "ilike", "x"], ["email", "ilike", "x"], ["phone", "ilike", "x"], ["mobile", "ilike", "x"]]);
    expect(noType.calls[0].kwargs?.fields).toEqual(["name", "email", "phone", "mobile", "city", "country_id"]);
  });

  it("get_customer refuses internal users and private addresses and hides the helper fields", async () => {
    const read = (rec: Record<string, unknown>) => fake({ results: { "res.partner.read": [{ id: 4, name: "Sara", ...rec }] } }).s;
    expect(await runOdooTool(read({ user_ids: [2], type: "contact" }), "get_customer", { id: 4 })).toEqual({ ok: false, error: "not_found" });
    expect(await runOdooTool(read({ user_ids: [], type: "private" }), "get_customer", { id: 4 })).toEqual({ ok: false, error: "not_found" });
    expect(await runOdooTool(read({ user_ids: [], type: "contact" }), "get_customer", { id: 4 })).toEqual({ ok: true, data: { id: 4, name: "Sara" } });
    const old = fake({ missing: ["user_ids", "type"], results: { "res.partner.read": [{ id: 4, name: "Sara" }] } });
    expect(await runOdooTool(old.s, "get_customer", { id: 4 })).toEqual({ ok: true, data: { id: 4, name: "Sara" } });
    expect(old.calls[0].kwargs?.fields).not.toContain("user_ids");
    expect(old.calls[0].kwargs?.fields).not.toContain("type");
  });

  it("search_products filters sale_ok and omits absent qty_available", async () => {
    const { s, calls } = fake({ missing: ["qty_available"] });
    await runOdooTool(s, "search_products", { query: "chair" });
    expect(calls[0].model).toBe("product.product");
    expect(calls[0].args[0]).toEqual(["&", ["sale_ok", "=", true], "|", ["name", "ilike", "chair"], ["default_code", "ilike", "chair"]]);
    expect(calls[0].kwargs?.fields).not.toContain("qty_available");
    expect(calls[0].kwargs?.fields).toContain("list_price");
  });

  it("get_product includes description_sale", async () => {
    const { s, calls } = fake({ results: { "product.product.read": [{ id: 2, name: "A", description_sale: false }] } });
    const r = await runOdooTool(s, "get_product", { id: 2 });
    expect(r).toEqual({ ok: true, data: { id: 2, name: "A", description_sale: null } });
    expect(calls[0].kwargs?.fields).toContain("description_sale");
  });

  it("returns qty_available only for storable products (Odoo 18+: is_storable)", async () => {
    const { s, calls } = fake({
      missing: ["type"],
      results: { "product.product.search_read": [{ id: 1, name: "Desk", qty_available: 4, is_storable: true }, { id: 2, name: "Fee", qty_available: 0, is_storable: false }] },
    });
    const r = await runOdooTool(s, "search_products", { query: "d" });
    expect(r).toEqual({ ok: true, data: [{ id: 1, name: "Desk", qty_available: 4 }, { id: 2, name: "Fee" }] });
    expect(calls[0].kwargs?.fields).toEqual(expect.arrayContaining(["qty_available", "is_storable"]));
  });

  it("returns qty_available only for storable products (Odoo 16/17: type or detailed_type)", async () => {
    const v17 = fake({
      missing: ["is_storable"],
      results: { "product.product.read": [{ id: 1, name: "Desk", qty_available: 4, type: "product" }] },
    });
    expect(await runOdooTool(v17.s, "get_product", { id: 1 })).toEqual({ ok: true, data: { id: 1, name: "Desk", qty_available: 4 } });
    expect(v17.calls[0].kwargs?.fields).toEqual(expect.arrayContaining(["qty_available", "type"]));
    const consu = fake({ missing: ["is_storable"], results: { "product.product.read": [{ id: 1, name: "Pen", qty_available: 0, type: "consu" }] } });
    expect(await runOdooTool(consu.s, "get_product", { id: 1 })).toEqual({ ok: true, data: { id: 1, name: "Pen" } });
    const detailed = fake({ missing: ["is_storable", "type"], results: { "product.product.read": [{ id: 1, name: "Desk", qty_available: 3, detailed_type: "product" }] } });
    // detailed_type is not in ALL; add it via a custom fieldsOf below.
    detailed.s.fieldsOf = async () => new Set([...ALL.filter((f) => f !== "is_storable" && f !== "type"), "detailed_type"]);
    expect(await runOdooTool(detailed.s, "get_product", { id: 1 })).toEqual({ ok: true, data: { id: 1, name: "Desk", qty_available: 3 } });
    expect(detailed.calls[0].kwargs?.fields).toContain("detailed_type");
  });

  it("omits qty_available when no storable field exists", async () => {
    const { s, calls } = fake({ missing: ["is_storable", "type"], results: { "product.product.read": [{ id: 1, name: "Desk", qty_available: 4 }] } });
    expect(await runOdooTool(s, "get_product", { id: 1 })).toEqual({ ok: true, data: { id: 1, name: "Desk" } });
    expect(calls[0].kwargs?.fields).not.toContain("qty_available");
  });

  it("search_orders validates and orders", async () => {
    const { s, calls } = fake();
    expect(await runOdooTool(s, "search_orders", {})).toEqual({ ok: false, error: "customer_id or query is required" });
    const bad = await runOdooTool(s, "search_orders", { query: "S1", state: "weird" });
    expect(bad.ok).toBe(false);
    await runOdooTool(s, "search_orders", { customer_id: 7, query: "S0", state: "sale" });
    expect(calls).toHaveLength(1);
    expect(calls[0].model).toBe("sale.order");
    expect(calls[0].args[0]).toEqual([["partner_id", "=", 7], ["name", "ilike", "S0"], ["state", "=", "sale"]]);
    expect(calls[0].kwargs).toMatchObject({ order: "date_order desc", limit: 10 });
  });

  it("get_order returns lines", async () => {
    const { s, calls } = fake({
      results: {
        "sale.order.read": [{ id: 3, name: "S3", partner_id: [7, "Sara"], delivery_status: false }],
        "sale.order.line.search_read": [{ id: 9, product_id: [4, "Desk"], price_unit: 5 }],
      },
    });
    const r = await runOdooTool(s, "get_order", { id: 3 });
    expect(r).toEqual({
      ok: true,
      data: { id: 3, name: "S3", partner_id: { id: 7, name: "Sara" }, delivery_status: null, lines: [{ id: 9, product_id: { id: 4, name: "Desk" }, price_unit: 5 }] },
    });
    expect(calls[1].model).toBe("sale.order.line");
    expect(calls[1].args).toEqual([[["order_id", "=", 3]]]);
    expect(calls[1].kwargs?.limit).toBe(200);
  });

  it("get_order marks lines_truncated when 200 lines come back", async () => {
    const lines = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, price_unit: 1 }));
    const { s } = fake({ results: { "sale.order.read": [{ id: 3, name: "S3" }], "sale.order.line.search_read": lines } });
    const r = (await runOdooTool(s, "get_order", { id: 3 })) as { ok: true; data: any };
    expect(r.data.lines).toHaveLength(200);
    expect(r.data.lines_truncated).toBe(true);
    const few = fake({ results: { "sale.order.read": [{ id: 3, name: "S3" }], "sale.order.line.search_read": lines.slice(0, 5) } });
    expect(((await runOdooTool(few.s, "get_order", { id: 3 })) as any).data).not.toHaveProperty("lines_truncated");
  });

  it("get_order not found", async () => {
    const { s } = fake();
    expect(await runOdooTool(s, "get_order", { id: 3 })).toEqual({ ok: false, error: "not_found" });
  });

  it("reports Sales not installed for both order tools", async () => {
    const { s, calls } = fake({ missing: ALL });
    expect(await runOdooTool(s, "search_orders", { query: "S1" })).toEqual({ ok: false, error: "Odoo Sales is not installed" });
    expect(await runOdooTool(s, "get_order", { id: 1 })).toEqual({ ok: false, error: "Odoo Sales is not installed" });
    expect(calls).toHaveLength(0);
  });

  it("never sends an empty fields list", async () => {
    const noOrderFields = ALL.filter((f) => ["partner_id", "date_order", "state", "amount_total", "currency_id"].includes(f));
    const { s, calls } = fake({ missing: ["name", ...noOrderFields], results: {} });
    await runOdooTool(s, "search_orders", { customer_id: 1 });
    await runOdooTool(s, "get_order", { id: 1 });
    const none = fake({ missing: ["name", "email", "phone", "mobile", "city", "country_id", "street", "commercial_company_name", "sale_order_count", "list_price", "default_code", "currency_id", "categ_id", "qty_available", "description_sale"] });
    expect(await runOdooTool(none.s, "get_customer", { id: 1 })).toEqual({ ok: false, error: "this Odoo does not expose the needed fields" });
    expect(await runOdooTool(none.s, "get_product", { id: 1 })).toEqual({ ok: false, error: "this Odoo does not expose the needed fields" });
    for (const c of [...calls, ...none.calls]) expect(c.kwargs?.fields).not.toEqual([]);
  });

  it("skips the lines call when no line fields exist", async () => {
    const { s, calls } = fake({ missing: LINE_ALL, results: { "sale.order.read": [{ id: 3, name: "S3" }] } });
    expect(await runOdooTool(s, "get_order", { id: 3 })).toEqual({ ok: true, data: { id: 3, name: "S3", lines: [] } });
    expect(calls.map((c) => c.model)).toEqual(["sale.order"]);
  });

  it("uses read-only methods only", async () => {
    const { s, calls } = fake({ results: { "sale.order.read": [{ id: 1 }] } });
    for (const n of ODOO_TOOL_NAMES) await runOdooTool(s, n, { id: 1, query: "q", customer_id: 1 });
    for (const c of calls) expect(["search_read", "read", "search_count"]).toContain(c.method);
    expect(calls.some((c) => c.model === "sale.order.line")).toBe(true);
  });

  it("rejects invalid args", async () => {
    const { s } = fake();
    for (const id of [1.5, "2", 0, -1, undefined]) {
      expect(await runOdooTool(s, "get_customer", { id })).toEqual({ ok: false, error: "id must be a positive integer" });
    }
    const r = await runOdooTool(s, "search_customers", { query: "a".repeat(201) });
    expect(r.ok).toBe(false);
    expect((await runOdooTool(s, "nope", {})).ok).toBe(false);
  });
});
