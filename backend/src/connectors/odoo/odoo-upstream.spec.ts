import { UPSTREAM_RESPONSE_MAX_BYTES } from "../connector-catalog";
import { ConnectorCredentials, sealJson } from "../connector-credentials";
import { UpstreamAuthError, UpstreamError, type UpstreamTarget } from "../connector-upstream";
import { OdooClient } from "./odoo-client";
import { OdooUpstream } from "./odoo-upstream";
import { ODOO_TOOLS } from "./odoo-tools";

const target: UpstreamTarget = {
  url: "https://acme.odoo.com",
  headers: {},
  trusted: true,
  provider: "odoo",
  odoo: { db: "acme", login: "a@b.c", apiKey: "k", uid: 2 },
};

function make(executeKw: (...a: any[]) => any, authenticate: (...a: any[]) => any = async () => 7) {
  const up = new OdooUpstream();
  const calls: any[][] = [];
  up.client = {
    authenticate: jest.fn(authenticate),
    executeKw: jest.fn(async (...a: any[]) => {
      calls.push(a);
      return executeKw(...a);
    }),
  } as unknown as OdooClient;
  return { up, calls };
}

const ok = (_u: string, _a: any, model: string, method: string) => (method === "fields_get" ? { id: {}, name: {} } : []);

describe("OdooUpstream", () => {
  it("initialize returns the company label", async () => {
    const { up } = make(async () => [{ company_id: [1, "Acme LLC"] }], async () => 2);
    expect(await up.initialize(target)).toEqual({ serverName: "Odoo", uid: 2, accountLabel: "Acme LLC" });
  });

  it("initialize falls back to the login", async () => {
    const { up } = make(async () => {
      throw new UpstreamError("odoo_error");
    }, async () => 2);
    expect((await up.initialize(target)).accountLabel).toBe("a@b.c");
  });

  it("listTools authenticates, then equals ODOO_TOOLS", async () => {
    const { up } = make(ok);
    expect(await up.listTools(target)).toEqual([...ODOO_TOOLS]);
    expect(up.client.authenticate).toHaveBeenCalledWith(target.url, "acme", "a@b.c", "k");
  });

  it("listTools rejects a bad key with UpstreamAuthError", async () => {
    const { up } = make(ok, async () => {
      throw new UpstreamAuthError(401);
    });
    await expect(up.listTools(target)).rejects.toBeInstanceOf(UpstreamAuthError);
  });

  it("re-authenticates once on an auth error", async () => {
    let n = 0;
    const { up } = make(async (...a: any[]) => {
      if (n++ === 0) throw new UpstreamAuthError(403);
      return ok(a[0], a[1], a[2], a[3]);
    });
    const r = await up.callTool(target, "search_customers", { query: "x" });
    expect(r.isError).toBe(false);
    expect(up.client.authenticate).toHaveBeenCalledTimes(1);
  });

  it("rejects when the retry also fails auth", async () => {
    const { up } = make(async () => {
      throw new UpstreamAuthError(403);
    });
    await expect(up.callTool(target, "search_customers", { query: "x" })).rejects.toBeInstanceOf(UpstreamAuthError);
  });

  it("authenticates when the stored uid is null", async () => {
    const { up, calls } = make(ok);
    await up.callTool({ ...target, odoo: { ...target.odoo!, uid: null } }, "search_customers", { query: "x" });
    expect(up.client.authenticate).toHaveBeenCalledTimes(1);
    expect(calls[0][1].uid).toBe(7);
  });

  it("a tool error is isError with the error text", async () => {
    const { up } = make(ok);
    const r = await up.callTool(target, "no_such_tool", {});
    expect(r.isError).toBe(true);
    expect(typeof (r.content[0] as any).text).toBe("string");
  });

  it("a missing Sales app is a tool error", async () => {
    const { up } = make(async (_u: string, _a: any, model: string, method: string) => {
      if (model === "sale.order" || model === "sale.order.line") throw new UpstreamError("odoo_app_missing");
      return ok(_u, _a, model, method);
    });
    const r = await up.callTool(target, "search_orders", { query: "S0" });
    expect(r).toEqual({ isError: true, content: [{ type: "text", text: "Odoo Sales is not installed" }], truncated: false });
  });

  it("other upstream errors propagate", async () => {
    const { up } = make(async () => {
      throw new UpstreamError("odoo_error");
    });
    await expect(up.callTool(target, "search_customers", { query: "x" })).rejects.toThrow("odoo_error");
  });

  it("truncates to the byte cap without splitting characters", async () => {
    const big = Array.from({ length: 5000 }, (_, i) => ({ id: i, name: "é".repeat(400) }));
    const { up } = make(async (_u: string, _a: any, _m: string, method: string) => (method === "fields_get" ? { id: {}, name: {} } : big));
    const r = await up.callTool(target, "search_customers", { query: "x", limit: 50 });
    const text = (r.content[0] as any).text as string;
    expect(r.truncated).toBe(true);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(UPSTREAM_RESPONSE_MAX_BYTES);
    expect(text).not.toContain("�");
  });

  it("caches fields_get for 10 minutes", async () => {
    let t = 0;
    const { up, calls } = make(ok);
    up.now = () => t;
    const fg = () => calls.filter((c) => c[3] === "fields_get").length;
    await up.callTool(target, "search_customers", { query: "x" });
    const first = fg();
    expect(first).toBeGreaterThan(0);
    await up.callTool(target, "search_customers", { query: "x" });
    expect(fg()).toBe(first);
    t = 10 * 60 * 1000 + 1;
    await up.callTool(target, "search_customers", { query: "x" });
    expect(fg()).toBe(first * 2);
  });

  it("keys the fields cache by login too", async () => {
    const { up, calls } = make(ok);
    const fg = () => calls.filter((c) => c[3] === "fields_get").length;
    await up.callTool(target, "search_customers", { query: "x" });
    const first = fg();
    await up.callTool({ ...target, odoo: { ...target.odoo!, login: "other@b.c" } }, "search_customers", { query: "x" });
    expect(fg()).toBe(first * 2);
  });
});

describe("ConnectorCredentials apikey", () => {
  it("returns the Odoo target with decrypted credentials", async () => {
    const odoo = { db: "acme", login: "a@b.c", apiKey: "k", uid: 2 };
    const row = { provider: "odoo", authKind: "apikey", serverUrl: "https://acme.odoo.com", tokenEnc: null, headersEnc: sealJson(odoo) };
    expect(await new ConnectorCredentials().target(row)).toEqual({
      url: "https://acme.odoo.com", headers: {}, trusted: true, provider: "odoo", odoo,
    });
    expect(await new ConnectorCredentials().target({ ...row, headersEnc: null })).toBeNull();
  });
});
