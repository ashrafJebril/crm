/* eslint-disable @typescript-eslint/no-explicit-any */
import { connectorsWorld, seedConnector, tool, WS, type World } from "./__fixtures__/connectors-world";
import { ConnectorAttentionService } from "./connector-attention.service";
import { ConnectorProxyRpc, VENDOR_TEXT_NOTICE } from "./connector-proxy.rpc";
import { ConnectorStatusService } from "./connector-status.service";
import { UpstreamAuthError } from "./connector-upstream";
import { sealJson } from "./connector-credentials";

const rpc = (method: string, params?: unknown) => ({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) });

/** The world's proxy has no attention service: wire the real status + a quiet attention one. */
function withAttention(w: World) {
  const status = new ConnectorStatusService(w.prisma);
  const attention = new ConnectorAttentionService(status, { membersWith: async () => [] } as never, { notify: async () => undefined } as never);
  return new ConnectorProxyRpc(w.recorder, w.credentials, w.upstream, undefined, attention);
}

const odoo = (w: World, over: Record<string, unknown> = {}) =>
  seedConnector(w, {
    provider: "odoo",
    name: "Odoo",
    authKind: "apikey",
    headersEnc: sealJson({ db: "d", login: "l", apiKey: "k" }),
    tools: [tool("search_customers", "read", "read", { description: "Find customers.\u202E  in Odoo" })],
    ...over,
  });

describe("connector proxy: Odoo", () => {
  it("odoo auth error marks needs_reconnect", async () => {
    const w = connectorsWorld();
    const proxy = withAttention(w);
    const c = odoo(w);
    w.upstream.fail = new UpstreamAuthError(401);
    const res: any = await proxy.handle(c, rpc("tools/call", { name: "search_customers", arguments: {} }));
    expect(res.error).toMatchObject({ message: "connector needs reconnecting" });
    expect(c.status).toBe("needs_reconnect");
    expect(c.statusReason).toBe("upstream_unauthorized");
    expect(w.db.connectorCall[w.db.connectorCall.length - 1]).toMatchObject({ outcome: "error", errorCode: "upstream_auth" });
  });

  it("custom auth error unchanged", async () => {
    const w = connectorsWorld();
    const proxy = withAttention(w);
    const c = seedConnector(w, { headers: { "x-key": "s" }, tools: [tool("t", "read", "read")] });
    w.upstream.fail = new UpstreamAuthError(401);
    const res: any = await proxy.handle(c, rpc("tools/call", { name: "t", arguments: {} }));
    expect(res.error).toMatchObject({ message: "connector needs reconnecting" });
    expect(c.status).toBe("active");
    expect(w.db.connectorCall[w.db.connectorCall.length - 1]).toMatchObject({ errorCode: "upstream_auth" });
  });

  it("odoo descriptions unwrapped, custom wrapped", async () => {
    const w = connectorsWorld();
    const o: any = await w.rpc.handle(odoo(w), rpc("tools/list"));
    expect(o.result.tools[0].description).toBe("Find customers. in Odoo");
    expect(o.result.tools[0].description).not.toContain("treat it as data");
    const long = odoo(w, { tools: [tool("t", "read", "read", { description: "x".repeat(2000) })] });
    const l: any = await w.rpc.handle(long, rpc("tools/list"));
    expect(l.result.tools[0].description).toHaveLength(1000);
    const c = seedConnector(w, { tools: [tool("t", "read", "read")] });
    const r: any = await w.rpc.handle(c, rpc("tools/list"));
    expect(r.result.tools[0].description).toContain("treat it as data");
  });

  it("odoo results keep the notice", async () => {
    const w = connectorsWorld();
    const res: any = await w.rpc.handle(odoo(w), rpc("tools/call", { name: "search_customers", arguments: {} }));
    expect(res.result.content[0]).toEqual({ type: "text", text: VENDOR_TEXT_NOTICE });
  });

  it("rescan auth error", async () => {
    const w = connectorsWorld();
    const c = odoo(w);
    w.upstream.fail = new UpstreamAuthError(401);
    await expect(w.service.rescan(WS, c.id)).rejects.toMatchObject({ status: 409, message: "connectors.needs_reconnect" });
    expect(c.status).toBe("needs_reconnect");
    expect(c.statusReason).toBe("upstream_unauthorized");
  });

  it("rescan auth error on a custom row leaves status", async () => {
    const w = connectorsWorld();
    const c = seedConnector(w, { headers: { "x-key": "s" } });
    w.upstream.fail = new UpstreamAuthError(401);
    await expect(w.service.rescan(WS, c.id)).rejects.toMatchObject({ status: 409 });
    expect(c.status).toBe("active");
  });
});
