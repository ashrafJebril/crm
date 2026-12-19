import { parseJsonPath, readJsonPath } from "../json-path";
import { checkUrl, expandV6, isPrivateAddress, pinnedLookup, SsrfError } from "../ssrf-guard";
import { HttpRequestExecutor } from "./http-request.executor";

describe("JSONPath subset", () => {
  const doc = { a: { b: [{ c: 1 }, { c: 2 }] }, "x y": { z: true }, list: [10, 20, 30] };
  it.each([
    ["$", doc],
    ["$.a.b[0].c", 1],
    ["$.a.b[1].c", 2],
    ["$.list[-1]", 30],
    ["$['x y'].z", true],
    ['$["x y"]["z"]', true],
    ["$.a.b[5].c", undefined],
    ["$.a.missing", undefined],
    ["$.list.c", undefined],
    ["$.a.b.c", undefined],
  ])("%s", (path, expected) => {
    expect(readJsonPath(doc, path)).toEqual(expected);
  });
  it("does not walk the prototype chain", () => {
    expect(readJsonPath({}, "$.constructor")).toBeUndefined();
  });
  it.each(["a.b", "$..a", "$.a[*]", "$.a[?(@.c)]", "$ a"])("rejects %s", (p) => {
    expect(() => parseJsonPath(p)).toThrow();
  });
});

describe("SSRF guard", () => {
  it.each([
    ["127.0.0.1", true],
    ["10.1.2.3", true],
    ["172.16.0.1", true],
    ["172.31.255.255", true],
    ["172.32.0.1", false],
    ["192.168.1.1", true],
    ["169.254.169.254", true],
    ["100.64.0.1", true],
    ["0.0.0.0", true],
    ["224.0.0.1", true],
    ["255.255.255.255", true],
    ["8.8.8.8", false],
    ["::1", true],
    ["::", true],
    ["fe80::1", true],
    ["fc00::1", true],
    ["fd12:3456::1", true],
    ["::ffff:127.0.0.1", true],
    ["::ffff:7f00:1", true],
    ["::ffff:8.8.8.8", false],
    ["2606:4700:4700::1111", false],
    ["not-an-ip", true],
  ])("%s private=%s", (ip, expected) => {
    expect(isPrivateAddress(ip)).toBe(expected);
  });

  it("expands IPv6 forms", () => {
    expect(expandV6("::1")).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(expandV6("::ffff:1.2.3.4")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x102, 0x304]);
    expect(expandV6("1::2::3")).toBeNull();
  });

  const resolveTo = (...addresses: string[]) => jest.fn(async () => addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));

  it("allows a public host and returns the address to pin", async () => {
    await expect(checkUrl("https://api.example.com/x", resolveTo("93.184.216.34"))).resolves.toMatchObject({ address: "93.184.216.34", family: 4 });
  });
  it.each([
    ["ftp://example.com/", /http and https/],
    ["file:///etc/passwd", /http and https/],
    ["https://user:pw@example.com/", /credentials/],
    ["http://localhost:3000/", /Internal/],
    ["http://db.internal/", /Internal/],
    ["not a url", /not valid/],
    ["http://127.0.0.1/", /private/],
    ["http://[::1]/", /private/],
    ["http://169.254.169.254/latest/meta-data", /private/],
  ])("refuses %s", async (url, err) => {
    await expect(checkUrl(url, resolveTo("93.184.216.34"))).rejects.toThrow(err);
  });
  it("refuses a host when ANY resolved address is private (DNS rebinding style answers)", async () => {
    await expect(checkUrl("https://evil.example/", resolveTo("93.184.216.34", "10.0.0.5"))).rejects.toBeInstanceOf(SsrfError);
  });
  it("refuses an unresolvable host", async () => {
    await expect(checkUrl("https://nx.example/", jest.fn(async () => { throw new Error("ENOTFOUND"); }))).rejects.toThrow(/resolve/);
    await expect(checkUrl("https://nx.example/", resolveTo())).rejects.toThrow(/resolve/);
  });
  it("pinnedLookup always answers the checked address", () => {
    const cb = jest.fn();
    pinnedLookup("1.2.3.4", 4)("anything.example", {}, cb);
    expect(cb).toHaveBeenCalledWith(null, "1.2.3.4", 4);
    const cbAll = jest.fn();
    pinnedLookup("1.2.3.4", 4)("x", { all: true }, cbAll);
    expect(cbAll).toHaveBeenCalledWith(null, [{ address: "1.2.3.4", family: 4 }]);
  });
});

describe("HttpRequestExecutor", () => {
  let exec: HttpRequestExecutor;
  let perform: jest.SpyInstance;
  const ctx = { trigger: { contact: { id: "c1", name: "Sara" } }, steps: {}, vars: { orderId: "o-9" } };

  beforeEach(() => {
    exec = new HttpRequestExecutor();
    exec.resolver = jest.fn(async () => [{ address: "93.184.216.34", family: 4 }]);
    perform = jest.spyOn(exec, "perform").mockResolvedValue({ status: 200, body: JSON.stringify({ data: [{ id: "r1", total: 5 }] }), contentType: "application/json" });
  });

  it("resolves variables in URL, headers and body; maps JSONPath into variables; saves the status", async () => {
    const out = await exec.execute(
      "ws1",
      {
        method: "POST",
        url: "https://api.example.com/orders/{{vars.orderId}}",
        headers: [{ key: "X-Name", value: "{{trigger.contact.name}}" }, { key: "Host", value: "evil" }],
        body: '{"id":"{{trigger.contact.id}}"}',
        saveStatusAs: "status",
        mappings: [{ path: "$.data[0].id", var: "remoteId" }, { path: "$.data[0].missing", var: "nothing" }],
      },
      ctx,
    );
    const input = perform.mock.calls[0][0];
    expect(input.url.toString()).toBe("https://api.example.com/orders/o-9");
    expect(input.address).toBe("93.184.216.34");
    expect(input.headers).toEqual({ "X-Name": "Sara", "Content-Type": "application/json" });
    expect(input.body).toBe('{"id":"c1"}');
    expect(input.timeoutMs).toBe(10_000);
    expect(out.failed).toBe(false);
    expect(out.vars).toEqual({ status: 200, remoteId: "r1", nothing: null });
    expect(out.output).toMatchObject({ ok: true, status: 200 });
  });

  it("a non-2xx answer takes the failure lane but still saves the status", async () => {
    perform.mockResolvedValue({ status: 503, body: "busy", contentType: "text/plain" });
    const out = await exec.execute("ws1", { method: "GET", url: "https://api.example.com/", saveStatusAs: "code" }, ctx);
    expect(out.failed).toBe(true);
    expect(out.vars).toEqual({ code: 503 });
    expect(out.output).toMatchObject({ ok: false, status: 503, body: "busy" });
  });

  it("a network error / timeout takes the failure lane (status 0)", async () => {
    perform.mockRejectedValue(new Error("The request timed out (10 s)"));
    const out = await exec.execute("ws1", { method: "GET", url: "https://api.example.com/", saveStatusAs: "code" }, ctx);
    expect(out).toMatchObject({ failed: true, vars: { code: 0 }, output: { ok: false, error: "The request timed out (10 s)" } });
  });

  it("refuses a private address before any request is made", async () => {
    exec.resolver = jest.fn(async () => [{ address: "10.0.0.1", family: 4 }]);
    const out = await exec.execute("ws1", { method: "GET", url: "https://internal.example.com/" }, ctx);
    expect(perform).not.toHaveBeenCalled();
    expect(out.failed).toBe(true);
    expect(String(out.output.error)).toMatch(/private/);
  });

  it("refuses a variable that turns the URL into a private address", async () => {
    const out = await exec.execute("ws1", { method: "GET", url: "{{vars.target}}" }, { ...ctx, vars: { target: "http://127.0.0.1:6379/" } });
    expect(perform).not.toHaveBeenCalled();
    expect(out.failed).toBe(true);
  });

  it("GET sends no body; an explicit Content-Type header wins", async () => {
    await exec.execute("ws1", { method: "GET", url: "https://api.example.com/", body: "ignored" }, ctx);
    expect(perform.mock.calls[0][0].body).toBeUndefined();
    await exec.execute("ws1", { method: "PUT", url: "https://api.example.com/", body: "a=1", headers: [{ key: "content-type", value: "text/plain" }] }, ctx);
    expect(perform.mock.calls[1][0].headers).toEqual({ "content-type": "text/plain" });
  });

  it("a non-JSON body maps `$` to the raw text", async () => {
    perform.mockResolvedValue({ status: 200, body: "plain", contentType: "text/plain" });
    const out = await exec.execute("ws1", { method: "GET", url: "https://api.example.com/", mappings: [{ path: "$", var: "raw" }, { path: "$.a", var: "a" }] }, ctx);
    expect(out.vars).toEqual({ raw: "plain", a: null });
  });
});

describe("HttpRequestExecutor.perform (real socket, pinned address)", () => {
  // perform() is only reached after checkUrl; here it is called directly so a
  // loopback test server can stand in for the remote host.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const http = require("node:http") as typeof import("node:http");
  let server: import("node:http").Server;
  let port = 0;
  const seen: Array<{ method?: string; url?: string; host?: string; body: string }> = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.push({ method: req.method, url: req.url, host: req.headers.host, body });
        if (req.url === "/slow") return; // never answers
        if (req.url === "/big") {
          res.writeHead(200);
          res.end(Buffer.alloc(1_100_000, 97));
          return;
        }
        if (req.url === "/redirect") {
          res.writeHead(302, { Location: "http://169.254.169.254/" });
          res.end();
          return;
        }
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: 1 }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as { port: number }).port;
  });
  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const exec = new HttpRequestExecutor();
  const call = (path: string, timeoutMs = 2000, method = "POST") =>
    exec.perform({ url: new URL(`http://api.example.test:${port}${path}`), address: "127.0.0.1", family: 4, method, headers: { "X-A": "1" }, body: method === "POST" ? "hi" : undefined, timeoutMs });

  it("connects to the pinned address (not a fresh DNS answer) and keeps the Host header", async () => {
    const res = await call("/ok");
    expect(res).toMatchObject({ status: 201, body: '{"ok":1}' });
    expect(seen.at(-1)).toMatchObject({ method: "POST", url: "/ok", host: `api.example.test:${port}`, body: "hi" });
  });
  it("does not follow redirects", async () => {
    const res = await call("/redirect", 2000, "GET");
    expect(res.status).toBe(302);
  });
  it("times out", async () => {
    await expect(call("/slow", 200)).rejects.toThrow(/timed out/);
  });
  it("caps the response size", async () => {
    await expect(call("/big", 3000, "GET")).rejects.toThrow(/too large/);
  });
});
