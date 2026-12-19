/* eslint-disable @typescript-eslint/no-explicit-any */
import { ZernioBudget } from "../../campaigns/sending/zernio-budget";
import { makeFakePrisma } from "../test-prisma";
import { MetaGraphClient } from "../whatsapp/meta-graph.client";
import { ChannelHealthService } from "./channel-health.service";
import { pageIssues, pageOverall, type PageHealth } from "./health-model";
import { PAGE_REQUIRED_FIELDS, PAGE_SUBSCRIBED_FIELDS, readPageHealth, readPageSubscription, readPageToken, resubscribePage } from "./page-health.reader";

const T0 = new Date("2026-12-19T10:00:00.000Z");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fetch answering by path; records calls. */
function graphStub(routes: Array<[RegExp, () => Response]>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = jest.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    for (const [re, fn] of routes) if (re.test(url)) return fn();
    return json({ error: { code: 100 } }, 400);
  });
  return { fetch, calls };
}

const ALL_FIELDS = { data: [{ id: "APP1", subscribed_fields: [...PAGE_SUBSCRIBED_FIELDS] }] };

describe("page-health.reader", () => {
  it("token: debug_token with the app token gives validity, expiry and missing scopes", async () => {
    const g = graphStub([[/debug_token/, () => json({ data: { is_valid: true, expires_at: 1_800_000_000, scopes: ["pages_messaging"] } })]]);
    const t = await readPageToken(g.fetch as any, "facebook", "PAGE_TOK", { appId: "APP1", appSecret: "S" });
    expect(t).toEqual({
      value: "valid",
      expiresAt: new Date(1_800_000_000 * 1000).toISOString(),
      scopes: ["pages_messaging"],
      missingScopes: ["pages_manage_metadata"],
      error: null,
    });
    expect(g.calls[0].url).toContain("input_token=PAGE_TOK");
    expect((g.calls[0].init.headers as any).Authorization).toBe("Bearer APP1|S");
  });

  it("token: /me fallback without app creds; OAuth 190 → invalid; other errors → unknown", async () => {
    expect((await readPageToken(graphStub([[/\/me/, () => json({ id: "PAGE" })]]).fetch as any, "facebook", "T")).value).toBe("valid");
    expect((await readPageToken(graphStub([[/\/me/, () => json({ error: { code: 190 } }, 400)]]).fetch as any, "facebook", "T")).value).toBe("invalid");
    const u = await readPageToken(graphStub([[/\/me/, () => json({ error: { code: 1 } }, 500)]]).fetch as any, "instagram", "T");
    expect(u).toMatchObject({ value: "unknown", error: "check_failed" });
  });

  it("subscription: subscribed / partial / not_subscribed", async () => {
    expect((await readPageSubscription(graphStub([[/subscribed_apps/, () => json(ALL_FIELDS)]]).fetch as any, "PAGE", "T", "APP1")).value).toBe("subscribed");
    const partial = await readPageSubscription(
      graphStub([[/subscribed_apps/, () => json({ data: [{ id: "APP1", subscribed_fields: ["messages", "feed"] }] })]]).fetch as any,
      "PAGE",
      "T",
      "APP1",
    );
    expect(partial).toMatchObject({ value: "partial", missingFields: PAGE_REQUIRED_FIELDS.filter((f) => f !== "messages") });
    expect((await readPageSubscription(graphStub([[/subscribed_apps/, () => json({ data: [{ id: "OTHER" }] })]]).fetch as any, "PAGE", "T", "APP1")).value).toBe(
      "not_subscribed",
    );
  });

  it("no token → missing_credentials, zero calls", async () => {
    const g = graphStub([]);
    const r = await readPageHealth(g.fetch as any, "facebook", { externalId: "PAGE" }, "PAGE");
    expect(r.page?.token.error).toBe("missing_credentials");
    expect(g.fetch).not.toHaveBeenCalled();
    expect(r.templates).toEqual({ error: "unsupported" });
  });

  it("resubscribe posts every inbox field", async () => {
    const g = graphStub([[/subscribed_apps/, () => json({ success: true })]]);
    expect(await resubscribePage(g.fetch as any, "PAGE", "T")).toEqual({ ok: true, error: null });
    expect(g.calls[0].init.method).toBe("POST");
    expect(decodeURIComponent(g.calls[0].url)).toContain(`subscribed_fields=${PAGE_SUBSCRIBED_FIELDS.join(",")}`);
    expect(PAGE_SUBSCRIBED_FIELDS).toEqual(expect.arrayContaining(["message_echoes", "message_reactions", "message_reads", "message_deliveries"]));
    const bad = graphStub([[/subscribed_apps/, () => json({ error: { code: 200 } }, 403)]]);
    expect(await resubscribePage(bad.fetch as any, "PAGE", "T")).toEqual({ ok: false, error: "permission_denied" });
  });
});

describe("page issues / overall", () => {
  const p = (over: Partial<PageHealth> = {}): PageHealth => ({
    kind: "facebook",
    pageId: "PAGE",
    token: { value: "valid", expiresAt: null, scopes: [], missingScopes: [], error: null },
    subscription: { value: "subscribed", fields: [], missingFields: [], error: null },
    ...over,
  });
  it("healthy / attention / critical / unknown", () => {
    expect(pageOverall(p())).toBe("healthy");
    expect(pageIssues(p({ token: { ...p().token, expiresAt: new Date(T0.getTime() + 86_400_000).toISOString() } }), T0)).toContain("token_expiring");
    expect(pageOverall(p({ subscription: { ...p().subscription, value: "partial" } }))).toBe("attention");
    expect(pageOverall(p({ token: { ...p().token, value: "invalid" } }))).toBe("critical");
    expect(pageOverall(p({ subscription: { ...p().subscription, value: "not_subscribed" } }))).toBe("critical");
    expect(pageOverall(p({ token: { ...p().token, value: "unknown" } }))).toBe("unknown");
  });
});

describe("ChannelHealthService — Facebook / Instagram channels", () => {
  const prev = { ...process.env };
  afterEach(() => {
    process.env = { ...prev };
  });

  function world() {
    const prisma: any = makeFakePrisma();
    const budget = new ZernioBudget({ ZERNIO_CAMPAIGN_RPM: "100000", ZERNIO_HEALTH_RPM: "100000" }, { now: () => 0, sleep: async () => undefined });
    const svc = new ChannelHealthService(prisma, {} as never, new MetaGraphClient(jest.fn() as any), budget);
    return { prisma, svc };
  }

  it("checks a Facebook Page: token + subscription become the channel's health", async () => {
    process.env.META_APP_ID = "APP1";
    process.env.META_APP_SECRET = "SECRET";
    const w = world();
    await w.prisma.integration.create({ data: { id: "intfb", workspaceId: "wsA", platform: "facebook", provider: "meta", pageId: "PAGE", accessToken: "PAGE_TOK" } });
    const ch = await w.prisma.channel.create({
      data: { workspaceId: "wsA", kind: "facebook", provider: "meta", externalId: "PAGE", displayName: "Page", integrationId: "intfb", status: "active", updatedAt: new Date("2026-01-01") },
    });
    const g = graphStub([
      [/debug_token/, () => json({ data: { is_valid: true, expires_at: 0, scopes: ["pages_messaging", "pages_manage_metadata"] } })],
      [/subscribed_apps/, () => json(ALL_FIELDS)],
    ]);
    w.svc.pageFetch = g.fetch as any;
    const dto: any = await w.svc.check("wsA", ch.id, { now: T0 });
    expect(dto.health).toMatchObject({ overall: "healthy", issues: [], page: { kind: "facebook", pageId: "PAGE", token: { value: "valid" }, subscription: { value: "subscribed" } } });
    expect(dto.health.quality.error).toBe("unsupported");
  });

  it("checks an Instagram channel through its linked Page; a missing subscription is critical", async () => {
    delete process.env.META_APP_ID;
    const w = world();
    await w.prisma.integration.create({
      data: { id: "intig", workspaceId: "wsA", platform: "instagram", provider: "meta", pageId: "IG1", accessToken: "PAGE_TOK", raw: JSON.stringify({ linkedFbPageId: "PAGE" }) },
    });
    const ch = await w.prisma.channel.create({
      data: { workspaceId: "wsA", kind: "instagram", provider: "meta", externalId: "IG1", displayName: "IG", integrationId: "intig", status: "active", updatedAt: new Date("2026-01-01") },
    });
    const g = graphStub([
      [/\/me\?/, () => json({ id: "PAGE" })],
      [/\/PAGE\/subscribed_apps/, () => json({ data: [] })],
    ]);
    w.svc.pageFetch = g.fetch as any;
    const dto: any = await w.svc.check("wsA", ch.id, { now: T0 });
    expect(dto.health).toMatchObject({ overall: "critical", issues: ["webhook_not_subscribed"], page: { kind: "instagram", pageId: "PAGE" } });
  });

  it("resubscribe (Refresh permissions) posts the subscription then re-checks, even inside the cooldown", async () => {
    delete process.env.META_APP_ID;
    const w = world();
    await w.prisma.integration.create({ data: { id: "intfb", workspaceId: "wsA", platform: "facebook", provider: "meta", pageId: "PAGE", accessToken: "PAGE_TOK" } });
    const ch = await w.prisma.channel.create({
      data: { workspaceId: "wsA", kind: "facebook", provider: "meta", externalId: "PAGE", displayName: "Page", integrationId: "intfb", status: "active", updatedAt: new Date("2026-01-01") },
    });
    let subscribed = false;
    const g = graphStub([
      [/\/me\?/, () => json({ id: "PAGE" })],
      [
        /subscribed_apps/,
        () => {
          const last = g.calls[g.calls.length - 1];
          if (last.init.method === "POST") {
            subscribed = true;
            return json({ success: true });
          }
          return json(subscribed ? ALL_FIELDS : { data: [] });
        },
      ],
    ]);
    w.svc.pageFetch = g.fetch as any;
    const before: any = await w.svc.check("wsA", ch.id, { now: T0 });
    expect(before.health.overall).toBe("critical");
    const out: any = await w.svc.resubscribe("wsA", ch.id, new Date(T0.getTime() + 1000));
    expect(out.ok).toBe(true);
    expect(out.channel.health).toMatchObject({ overall: "healthy", page: { subscription: { value: "subscribed" } } });
  });

  it("resubscribe refuses WhatsApp numbers", async () => {
    const w = world();
    const ch = await w.prisma.channel.create({ data: { workspaceId: "wsA", kind: "whatsapp", provider: "meta", externalId: "pn", displayName: "N", status: "active", updatedAt: new Date() } });
    await expect(w.svc.resubscribe("wsA", ch.id)).rejects.toMatchObject({ response: { message: "channels.health_unsupported" } });
  });
});
