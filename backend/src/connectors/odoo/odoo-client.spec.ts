import { Readable } from "node:stream";
import { UpstreamAuthError, UpstreamError } from "../connector-upstream";
import { SafeFetchError, type SafeFetchDeps, type SafeRequest } from "../safe-fetch";
import { normalizeOdooUrl, OdooClient } from "./odoo-client";

function fake(body: unknown, status = 200) {
  const calls: SafeRequest[] = [];
  const deps: SafeFetchDeps = {
    async resolve() {
      return [{ address: "93.184.216.34", family: 4 }];
    },
    async request(req) {
      calls.push(req);
      const text = typeof body === "string" ? body : JSON.stringify(body);
      return { status, headers: {}, body: Readable.from([Buffer.from(text)]), abort: () => undefined };
    },
  };
  return { deps, calls };
}
const reason = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as SafeFetchError).reason;
  }
  return null;
};
const AUTH = { db: "d", uid: 7, apiKey: "SECRET-KEY" };
const BASE = "https://acme.odoo.com";

describe("odoo client", () => {
  it("normalizes to the origin", () => {
    expect(normalizeOdooUrl("https://acme.odoo.com/odoo/action-1?x=1")).toBe("https://acme.odoo.com");
  });

  it("refuses :8069 and http", () => {
    expect(reason(() => normalizeOdooUrl("https://erp.example.com:8069"))).toBe("port_not_allowed");
    expect(reason(() => normalizeOdooUrl("http://erp.example.com", { NODE_ENV: "production" } as NodeJS.ProcessEnv))).toBe("not_https");
    expect(() => normalizeOdooUrl("http://localhost:8069", { NODE_ENV: "production" } as NodeJS.ProcessEnv)).toThrow(SafeFetchError);
    expect(normalizeOdooUrl("http://localhost:8069", { NODE_ENV: "test" } as NodeJS.ProcessEnv)).toBe("http://localhost:8069");
  });

  it("authenticate posts common.authenticate", async () => {
    const f = fake({ jsonrpc: "2.0", id: 1, result: 42 });
    const uid = await new OdooClient(f.deps).authenticate(BASE, "d", "me@x.com", "SECRET-KEY");
    expect(uid).toBe(42);
    expect(f.calls[0].method).toBe("POST");
    expect(f.calls[0].url.href).toBe("https://acme.odoo.com/jsonrpc");
    const body = JSON.parse(f.calls[0].body!);
    expect(body).toMatchObject({
      jsonrpc: "2.0",
      method: "call",
      params: { service: "common", method: "authenticate", args: ["d", "me@x.com", "SECRET-KEY", {}] },
    });
  });

  it("authenticate false -> UpstreamAuthError", async () => {
    const f = fake({ jsonrpc: "2.0", id: 1, result: false });
    await expect(new OdooClient(f.deps).authenticate(BASE, "d", "l", "k")).rejects.toBeInstanceOf(UpstreamAuthError);
  });

  it("executeKw shape", async () => {
    const f = fake({ jsonrpc: "2.0", id: 1, result: [{ id: 1 }] });
    const out = await new OdooClient(f.deps).executeKw(BASE, AUTH, "res.partner", "search_read", [[["name", "ilike", "a"]]], { limit: 5 });
    expect(out).toEqual([{ id: 1 }]);
    const body = JSON.parse(f.calls[0].body!);
    expect(body.params).toEqual({
      service: "object",
      method: "execute_kw",
      args: ["d", 7, "SECRET-KEY", "res.partner", "search_read", [[["name", "ilike", "a"]]], { limit: 5 }],
    });
    const f2 = fake({ jsonrpc: "2.0", id: 1, result: 3 });
    await new OdooClient(f2.deps).executeKw(BASE, AUTH, "res.partner", "search_count", [[]]);
    expect(JSON.parse(f2.calls[0].body!).params.args[6]).toEqual({});
  });

  it("AccessDenied -> UpstreamAuthError", async () => {
    const f = fake({ jsonrpc: "2.0", id: 1, error: { message: "x", data: { name: "odoo.exceptions.AccessDenied", message: "Access Denied" } } });
    await expect(new OdooClient(f.deps).executeKw(BASE, AUTH, "m", "read", [])).rejects.toMatchObject({ name: "UpstreamAuthError", status: 403 });
  });

  it("missing model -> odoo_app_missing", async () => {
    for (const message of ["Object crm.lead doesn't exist", "KeyError: 'crm.lead'"]) {
      const f = fake({ jsonrpc: "2.0", id: 1, error: { data: { name: "builtins.KeyError", message } } });
      await expect(new OdooClient(f.deps).executeKw(BASE, AUTH, "crm.lead", "read", [])).rejects.toEqual(new UpstreamError("odoo_app_missing"));
    }
  });

  it("other Odoo error -> odoo_error, message not leaked", async () => {
    const f = fake({ jsonrpc: "2.0", id: 1, error: { message: "Odoo Server Error", data: { name: "x.Boom", message: "secret traceback SECRET-KEY", debug: "Traceback..." } } });
    const err = (await new OdooClient(f.deps).executeKw(BASE, AUTH, "m", "read", []).catch((e: Error) => e)) as Error;
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.message).toBe("odoo_error");
    expect(err.message).not.toContain("secret");
  });

  it("non-JSON or non-200", async () => {
    await expect(new OdooClient(fake("<html>").deps).executeKw(BASE, AUTH, "m", "read", [])).rejects.toEqual(new UpstreamError("not_odoo"));
    await expect(new OdooClient(fake({}, 502).deps).executeKw(BASE, AUTH, "m", "read", [])).rejects.toEqual(new UpstreamError("http_502"));
    await expect(new OdooClient(fake({ foo: 1 }).deps).executeKw(BASE, AUTH, "m", "read", [])).rejects.toEqual(new UpstreamError("not_odoo"));
  });

  it("SafeFetchError propagates", async () => {
    await expect(new OdooClient(fake({}).deps).authenticate("https://erp.example.com:8069", "d", "l", "k")).rejects.toBeInstanceOf(SafeFetchError);
  });
});
