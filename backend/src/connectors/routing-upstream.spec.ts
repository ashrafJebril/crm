import type { HttpConnectorUpstream, UpstreamTarget } from "./connector-upstream";
import type { OdooUpstream } from "./odoo/odoo-upstream";
import { RoutingUpstream } from "./routing-upstream";

const fake = (name: string) => ({
  initialize: jest.fn(async () => ({ serverName: name })),
  listTools: jest.fn(async () => []),
  callTool: jest.fn(async () => ({ content: [], isError: false, truncated: false })),
});

describe("RoutingUpstream", () => {
  it("routes by provider", async () => {
    const http = fake("http");
    const odoo = fake("odoo");
    const r = new RoutingUpstream(http as unknown as HttpConnectorUpstream, odoo as unknown as OdooUpstream);
    const base = { url: "https://x.example", headers: {}, trusted: true };
    await r.initialize({ ...base, provider: "odoo" } as UpstreamTarget);
    expect(odoo.initialize).toHaveBeenCalledTimes(1);
    expect(http.initialize).not.toHaveBeenCalled();
    await r.callTool(base, "t", {});
    await r.listTools(base);
    expect(http.callTool).toHaveBeenCalledTimes(1);
    expect(http.listTools).toHaveBeenCalledTimes(1);
    expect(odoo.callTool).not.toHaveBeenCalled();
  });
});
