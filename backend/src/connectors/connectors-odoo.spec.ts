/* eslint-disable @typescript-eslint/no-explicit-any */
import { Logger } from "@nestjs/common";
import { connectorsWorld, seedConnector, tool, WS } from "./__fixtures__/connectors-world";
import { openJson } from "./connector-credentials";
import { storedTools } from "./connector-tools";
import { UpstreamAuthError } from "./connector-upstream";
import { ODOO_TOOLS } from "./odoo/odoo-tools";

const fail = (p: Promise<unknown>) => p.then(() => null, (e: any) => ({ status: e.getStatus?.(), body: e.getResponse?.() }));
const INPUT = { url: "https://acme.odoo.com/web#x", db: "acme", login: "boss@acme.example", apiKey: "odoo_key_SECRET_123" };

function world() {
  const w = connectorsWorld();
  w.upstream.initResult = { serverName: "Odoo", uid: 7, accountLabel: "Boss (acme)" };
  return w;
}

describe("connectOdoo", () => {
  it("creates an active Odoo connector", async () => {
    const w = world();
    const d = await w.service.connectOdoo(WS, "u1", INPUT);
    expect(d).toMatchObject({ provider: "odoo", name: "Odoo", status: "active", accountLabel: "Boss (acme)", headers: [], serverHost: "acme.odoo.com" });
    expect(d.tools).toHaveLength(ODOO_TOOLS.length);
    expect(d.tools.every((t) => t.access === "read")).toBe(true);
    const row = w.db.connector[0];
    expect(row).toMatchObject({ authKind: "apikey", serverUrl: "https://acme.odoo.com" });
    expect(row.lServerId).toBeTruthy();
    expect(openJson(row.headersEnc)).toEqual({ db: "acme", login: INPUT.login, apiKey: INPUT.apiKey, uid: 7 });
    expect(w.upstream.lists[0]).toMatchObject({ url: "https://acme.odoo.com", headers: {}, trusted: true, provider: "odoo", odoo: { db: "acme", login: INPUT.login, apiKey: INPUT.apiKey, uid: null } });
  });

  it("secrets never leak", async () => {
    const w = world();
    const spies = (["log", "warn", "error", "debug", "verbose"] as const).map((m) => jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined));
    const d = await w.service.connectOdoo(WS, "u1", INPUT);
    const blob = JSON.stringify([d, await w.service.list(WS), spies.map((s) => s.mock.calls)]);
    expect(blob).not.toContain(INPUT.apiKey);
    expect(blob).not.toContain(INPUT.login);
    spies.forEach((s) => s.mockRestore());
  });

  it("refuses unsafe URLs", async () => {
    const w = world();
    const e = await fail(w.service.connectOdoo(WS, "u1", { ...INPUT, url: "https://erp.example.com:8069" }));
    expect(e).toMatchObject({ status: 400, body: { message: "connectors.unsafe_url", reason: "port_not_allowed" } });
    expect(w.db.connector).toHaveLength(0);
    expect(w.upstream.lists).toHaveLength(0);
  });

  it("refuses invalid inputs before any upstream call", async () => {
    const w = world();
    for (const bad of [{ db: "  " }, { login: "" }, { apiKey: "a\nb" }, { apiKey: 5 }, { db: "x".repeat(201) }]) {
      const e = await fail(w.service.connectOdoo(WS, "u1", { ...INPUT, ...bad }));
      expect(e).toMatchObject({ status: 400, body: { message: "connectors.check_failed", reason: "invalid_credentials_input" } });
    }
    expect(w.upstream.lists).toHaveLength(0);
    expect(w.db.connector).toHaveLength(0);
  });

  it("bad credentials", async () => {
    const w = world();
    w.upstream.fail = new UpstreamAuthError(401);
    const e = await fail(w.service.connectOdoo(WS, "u1", INPUT));
    expect(e).toMatchObject({ status: 400, body: { message: "connectors.check_failed", reason: "unauthorized" } });
    expect(w.db.connector).toHaveLength(0);
  });

  it("one per workspace", async () => {
    const w = world();
    await w.service.connectOdoo(WS, "u1", INPUT);
    const e = await fail(w.service.connectOdoo(WS, "u1", INPUT));
    expect(e).toMatchObject({ status: 409, body: { message: "connectors.odoo_exists" } });
    expect(w.db.connector).toHaveLength(1);
  });

  it("reconnect keeps the row", async () => {
    const w = world();
    const first = await w.service.connectOdoo(WS, "u1", INPUT);
    const row = w.db.connector[0];
    row.status = "needs_reconnect";
    row.statusReason = "unauthorized";
    row.tools = storedTools(row.tools).map((t) => (t.name === first.tools[0].name ? { ...t, access: "off" } : t));
    const d = await w.service.connectOdoo(WS, "u2", { ...INPUT, apiKey: "new_key_456" });
    expect(d.id).toBe(first.id);
    expect(d).toMatchObject({ status: "active", statusReason: null });
    expect(d.tools.find((t) => t.name === first.tools[0].name)?.access).toBe("off");
    expect(w.db.connector).toHaveLength(1);
    expect(openJson(w.db.connector[0].headersEnc)).toMatchObject({ apiKey: "new_key_456", uid: 7 });
    expect(w.db.connector[0].connectedById).toBe("u2");
  });

  it("connect after disconnect reuses the row", async () => {
    const w = world();
    const first = await w.service.connectOdoo(WS, "u1", INPUT);
    await w.service.disconnect(WS, first.id);
    expect(w.db.connector[0]).toMatchObject({ status: "disconnected", headersEnc: null });
    const before = w.lRequests.length;
    const d = await w.service.connectOdoo(WS, "u1", INPUT);
    expect(d.id).toBe(first.id);
    expect(d.status).toBe("active");
    expect(w.db.connector).toHaveLength(1);
    expect(w.db.connector[0]).toMatchObject({ disconnectedAt: null });
    expect(w.db.connector[0].lServerId).toBeTruthy();
    expect(w.lRequests.slice(before).some((r) => r.method === "POST" && /mcp-servers$/.test(r.path))).toBe(true);
  });
});
void seedConnector; void tool;
