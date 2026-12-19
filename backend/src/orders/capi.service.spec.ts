import { HttpException } from "@nestjs/common";
import { WORKFLOW_TRIGGER_EVENT } from "../workflows/workflow-events";
import { CapiService } from "./capi.service";
import { CAPI_BACKOFF_MS, nextAttemptAfter, normalizePhone, sha256 } from "./capi-payload";
import { fakeFetch, makeParityPrisma } from "./test-parity-prisma";

const NOW = new Date("2026-11-20T12:00:00.000Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const later = (ms: number) => new Date(NOW.getTime() + ms);

type Reply = { status: number; body: unknown } | Error;

function world(opts: { settings?: Record<string, unknown> | null; replies?: Reply[]; conn?: Record<string, unknown> } = {}) {
  const prisma = makeParityPrisma({
    contact: [
      { id: "kw", workspaceId: "ws1", name: "WA", phone: "+962 79 000 0001", email: "Lona@Example.com", externalSource: null, externalId: null, lastAdReferralId: null },
      { id: "kf", workspaceId: "ws1", name: "FB", phone: null, email: null, externalSource: "facebook", externalId: "7001001", lastAdReferralId: null },
      { id: "ki", workspaceId: "ws1", name: "IG", phone: null, email: null, externalSource: "instagram", externalId: "8001001", lastAdReferralId: null },
      { id: "kz", workspaceId: "ws1", name: "No id", phone: null, email: null, externalSource: "facebook", externalId: "zernio-abc", lastAdReferralId: null },
      { id: "kn", workspaceId: "ws1", name: "No conv", phone: null, email: null, externalSource: null, externalId: null, lastAdReferralId: null },
    ],
    conversation: [
      { id: "cw", workspaceId: "ws1", contactId: "kw", channel: "whatsapp", channelId: "chw", updatedAt: NOW },
      { id: "cf", workspaceId: "ws1", contactId: "kf", channel: "facebook", channelId: "chf", updatedAt: NOW },
      { id: "ci", workspaceId: "ws1", contactId: "ki", channel: "instagram", channelId: "chi", updatedAt: NOW },
      { id: "cz", workspaceId: "ws1", contactId: "kz", channel: "facebook", channelId: "chz", updatedAt: NOW },
    ],
    channel: [
      { id: "chw", workspaceId: "ws1", kind: "whatsapp", provider: "meta", externalId: "1090001", config: { wabaId: "5550001" } },
      { id: "chf", workspaceId: "ws1", kind: "facebook", provider: "meta", externalId: "900100", config: null },
      { id: "chi", workspaceId: "ws1", kind: "instagram", provider: "meta", externalId: "1784000", config: null },
      { id: "chz", workspaceId: "ws1", kind: "facebook", provider: "zernio", externalId: "65a0f0e0c0ffee", config: {} },
    ],
    metaAdsConnection: opts.conn ? [{ id: "mac", workspaceId: "ws1", ...opts.conn }] : [],
    adReferral: [],
  } as never);
  if (opts.settings !== null) {
    prisma.db.capiSettings.push({
      workspaceId: "ws1",
      enabled: true,
      datasetId: "123456789",
      accessTokenEnc: "TOKEN-abc",
      leadStageKey: "hot_lead",
      purchaseOnOrder: true,
      defaultCurrency: "JOD",
      testEventCode: null,
      attributionWindowDays: 7,
      updatedAt: NOW,
      ...(opts.settings ?? {}),
    });
  }
  const touch = (id: string, conversationId: string, contactId: string, when: Date, ctwaClid: string | null = `clid-${id}`) =>
    prisma.db.adReferral.push({ id, workspaceId: "ws1", adSourceId: "A", conversationId, contactId, messageId: `m_${id}`, provider: "meta", ctwaClid, referredAt: when });
  const timeline = { record: jest.fn(async () => ({ id: "e" })) };
  const graph = fakeFetch(opts.replies ?? [{ status: 200, body: { events_received: 1, fbtrace_id: "t" } }]);
  const svc = new CapiService(prisma as never, timeline as never, graph.fn);
  return { prisma, svc, timeline, graph, touch };
}

async function rejection(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err) => err,
  );
  expect(e).toBeInstanceOf(HttpException);
  return { status: (e as HttpException).getStatus(), message: ((e as HttpException).getResponse() as { message: string }).message };
}

const row = (w: ReturnType<typeof world>, i = 0) => w.prisma.db.capiEvent[i];

describe("CAPI payload per channel (business_messaging)", () => {
  it("WhatsApp: ctwa_clid from the click + WABA id + hashed phone/email, custom_data for Purchase", async () => {
    const w = world();
    w.touch("r1", "cw", "kw", daysAgo(2));
    const res = await w.svc.enqueueRow("ws1", { eventName: "Purchase", contactId: "kw", conversationId: "cw", value: 41.5, currency: "jod", eventId: "pub-1" }, NOW);
    expect(res).toMatchObject({ status: "queued" });
    // Without an order, the conversation's latest touch is used.
    expect(row(w)).toMatchObject({ status: "queued", eventId: "pub-1", adReferralId: "r1" });
    expect(row(w).payload).toMatchObject({ user_data: { ctwa_clid: "clid-r1" }, custom_data: { value: 41.5, currency: "JOD" } });

    const w2 = world();
    w2.touch("r1", "cw", "kw", daysAgo(2));
    w2.prisma.db.order.push({ id: "o1", workspaceId: "ws1", publicId: "pub-o1", contactId: "kw", conversationId: "cw", adReferralId: "r1", value: 41.5, currency: "JOD" });
    await w2.svc.enqueueRow("ws1", { eventName: "Purchase", contactId: "kw", orderId: "o1" }, NOW);
    expect(row(w2)).toMatchObject({ status: "queued", eventId: "pub-o1", conversationId: "cw", adReferralId: "r1" });
    expect(row(w2).payload).toEqual({
      event_name: "Purchase",
      event_time: Math.floor(NOW.getTime() / 1000),
      event_id: "pub-o1",
      action_source: "business_messaging",
      messaging_channel: "whatsapp",
      user_data: {
        whatsapp_business_account_id: "5550001",
        ctwa_clid: "clid-r1",
        ph: [sha256("962790000001")],
        em: [sha256("lona@example.com")],
      },
      custom_data: { value: 41.5, currency: "JOD" },
    });
  });

  it("WhatsApp rule: a click older than 7 days, or a touch without ctwa_clid, is skipped (Meta policy)", async () => {
    const w = world();
    w.touch("old", "cw", "kw", daysAgo(8));
    w.prisma.db.order.push({ id: "o1", workspaceId: "ws1", publicId: "p1", contactId: "kw", conversationId: "cw", adReferralId: "old", value: 1, currency: "JOD" });
    expect(await w.svc.enqueue("ws1", { eventName: "Purchase", contactId: "kw", orderId: "o1" })).toBeNull();
    expect(row(w)).toMatchObject({ status: "skipped", error: "wa_click_expired" });

    w.touch("noclid", "cw", "kw", daysAgo(1), null);
    w.prisma.db.order.push({ id: "o2", workspaceId: "ws1", publicId: "p2", contactId: "kw", conversationId: "cw", adReferralId: "noclid", value: 1, currency: "JOD" });
    await w.svc.enqueueRow("ws1", { eventName: "Purchase", contactId: "kw", orderId: "o2" }, NOW);
    expect(row(w, 1)).toMatchObject({ status: "skipped", error: "wa_not_from_ad" });
  });

  it("Messenger: page_id (the Meta channel's page) + page_scoped_user_id; no 7-day limit", async () => {
    const w = world();
    w.touch("rf", "cf", "kf", daysAgo(40));
    w.prisma.db.order.push({ id: "o1", workspaceId: "ws1", publicId: "p1", contactId: "kf", conversationId: "cf", adReferralId: "rf", value: 9, currency: "USD" });
    await w.svc.enqueueRow("ws1", { eventName: "Purchase", contactId: "kf", orderId: "o1" }, NOW);
    expect(row(w).payload).toMatchObject({
      messaging_channel: "messenger",
      user_data: { page_id: "900100", page_scoped_user_id: "7001001" },
      custom_data: { value: 9, currency: "USD" },
    });
  });

  it("Messenger on a Zernio channel uses the Meta Ads connection's page; a non-Meta contact id is skipped", async () => {
    const w = world({ conn: { pageId: "900200", tokenEnc: null } });
    w.prisma.db.contact.find((c: { id: string }) => c.id === "kz")!.externalId = "7009999";
    await w.svc.enqueueRow("ws1", { eventName: "Lead", contactId: "kz" }, NOW);
    expect(row(w).payload).toMatchObject({ user_data: { page_id: "900200", page_scoped_user_id: "7009999" } });
    expect(row(w).payload).not.toHaveProperty("custom_data");

    const w2 = world();
    await w2.svc.enqueueRow("ws1", { eventName: "Lead", contactId: "kz" }, NOW);
    expect(row(w2)).toMatchObject({ status: "skipped", error: "no_meta_identity" });
    w2.prisma.db.contact.find((c: { id: string }) => c.id === "kz")!.externalId = "7009999";
    await w2.svc.enqueueRow("ws1", { eventName: "Lead", contactId: "kz", eventId: "x2" }, NOW);
    expect(row(w2, 1)).toMatchObject({ status: "skipped", error: "no_page_id" });
  });

  it("Instagram: ig_account_id + ig_sid", async () => {
    const w = world();
    await w.svc.enqueueRow("ws1", { eventName: "Purchase", contactId: "ki", value: 12, eventId: "pi" }, NOW);
    expect(row(w).payload).toMatchObject({
      messaging_channel: "instagram",
      user_data: { ig_account_id: "1784000", ig_sid: "8001001" },
      custom_data: { value: 12, currency: "JOD" },
    });
  });

  it("skips (stored, enqueue → null) when disabled, without dataset or token, or without a conversation", async () => {
    const cases: Array<[Record<string, unknown>, string, string]> = [
      [{ enabled: false }, "kf", "capi_disabled"],
      [{ datasetId: null }, "kf", "no_dataset"],
      [{ accessTokenEnc: null }, "kf", "no_token"],
      [{}, "kn", "no_conversation"],
    ];
    for (const [settings, contactId, reason] of cases) {
      const w = world({ settings });
      expect(await w.svc.enqueue("ws1", { eventName: "Lead", contactId })).toBeNull();
      expect(row(w)).toMatchObject({ status: "skipped", error: reason });
    }
    const none = world({ settings: null });
    expect(await none.svc.enqueue("ws1", { eventName: "Lead", contactId: "kf" })).toBeNull();
    expect(row(none)).toMatchObject({ status: "skipped", error: "capi_disabled" });
    // An unknown contact stores nothing.
    expect(await none.svc.enqueue("ws1", { eventName: "Lead", contactId: "ghost" })).toBeNull();
    expect(none.prisma.db.capiEvent).toHaveLength(1);
  });

  it("falls back to the Meta Ads connection token", async () => {
    const w = world({ settings: { accessTokenEnc: null }, conn: { tokenEnc: "ADS-TOKEN" } });
    expect(await w.svc.enqueueRow("ws1", { eventName: "Lead", contactId: "kf" }, NOW)).toMatchObject({ status: "queued" });
    await w.svc.processDue(later(1));
    expect(w.graph.calls[0].body.access_token).toBe("ADS-TOKEN");
  });

  it("pure helpers: phone normalization and the backoff schedule", () => {
    expect(normalizePhone("+962 79-000 0001")).toBe("962790000001");
    expect(normalizePhone("00962790000001")).toBe("962790000001");
    expect(normalizePhone("12")).toBeNull();
    expect(nextAttemptAfter(1, NOW)).toEqual(later(60_000));
    expect(nextAttemptAfter(5, NOW)).toEqual(later(12 * 3_600_000));
    expect(nextAttemptAfter(6, NOW)).toBeNull();
  });
});

describe("idempotency", () => {
  it("one row per (workspace, eventName, eventId); Lead default event id = lead:<contact>:<referral|none>", async () => {
    const w = world();
    const a = await w.svc.enqueue("ws1", { eventName: "Lead", contactId: "kf" });
    const b = await w.svc.enqueue("ws1", { eventName: "Lead", contactId: "kf" });
    expect(a).toEqual(b);
    expect(w.prisma.db.capiEvent).toHaveLength(1);
    expect(row(w).eventId).toBe("lead:kf:none");

    w.touch("rf2", "cf", "kf", daysAgo(1));
    await w.svc.enqueue("ws1", { eventName: "Lead", contactId: "kf" });
    expect(w.prisma.db.capiEvent.map((r: { eventId: string }) => r.eventId)).toEqual(["lead:kf:none", "lead:kf:rf2"]);

    // Same id, other event name: a separate row.
    await w.svc.enqueue("ws1", { eventName: "Purchase", contactId: "kf", eventId: "lead:kf:none", value: 1 });
    expect(w.prisma.db.capiEvent).toHaveLength(3);
  });

  it("a concurrent duplicate insert (P2002) returns the existing row", async () => {
    const w = world();
    await w.svc.enqueue("ws1", { eventName: "Lead", contactId: "kf", eventId: "dup" });
    const findUnique = w.prisma.capiEvent.findUnique;
    findUnique.mockImplementationOnce(async () => null); // the pre-check misses (race)
    const again = await w.svc.enqueueRow("ws1", { eventName: "Lead", contactId: "kf", eventId: "dup" });
    expect(again).toMatchObject({ id: row(w).id });
    expect(w.prisma.db.capiEvent).toHaveLength(1);
  });
});

describe("outbox worker", () => {
  it("sends due rows to /{version}/{dataset}/events with the token in the body and test_event_code; records capi_sent", async () => {
    const w = world({ settings: { testEventCode: "TEST123" } });
    await w.svc.enqueueRow("ws1", { eventName: "Purchase", contactId: "kf", value: 7, eventId: "p1" }, NOW);
    expect(await w.svc.processDue(later(1))).toEqual({ claimed: 1, sent: 1 });
    expect(w.graph.calls[0].url).toBe("https://graph.facebook.com/v21.0/123456789/events");
    expect(w.graph.calls[0].body).toMatchObject({ access_token: "TOKEN-abc", test_event_code: "TEST123", data: [expect.objectContaining({ event_id: "p1" })] });
    expect(row(w)).toMatchObject({ status: "sent", attempts: 1, responseCode: 200, responseBody: { events_received: 1, fbtrace_id: "t" }, error: null });
    expect(row(w).sentAt).toEqual(later(1));
    expect(w.timeline.record).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "cf", type: "capi_sent", data: expect.objectContaining({ eventName: "Purchase", value: 7, currency: "JOD", status: "sent" }) }),
    );
    // Nothing left to do.
    expect(await w.svc.processDue(later(60_000 * 60))).toEqual({ claimed: 0, sent: 0 });
    expect(w.graph.fn).toHaveBeenCalledTimes(1);
  });

  it("retries with backoff 1m, 5m, 30m, 2h, 12h then dead; stores the response; capi_failed once", async () => {
    const w = world({ replies: [{ status: 400, body: { error: { message: "Invalid parameter TOKEN-abc", code: 100 } } }] });
    await w.svc.enqueueRow("ws1", { eventName: "Lead", contactId: "kf" }, NOW);
    let t = later(1);
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      // Not due yet a millisecond early (except the first).
      if (i > 0) expect((await w.svc.processDue(new Date(t.getTime() - 1))).claimed).toBe(0);
      expect((await w.svc.processDue(t)).claimed).toBe(1);
      const r = row(w);
      expect(r.attempts).toBe(i + 1);
      if (i < 5) {
        expect(r.status).toBe("failed");
        waits.push(r.nextAttemptAt.getTime() - t.getTime());
        t = r.nextAttemptAt;
      }
    }
    expect(waits).toEqual([...CAPI_BACKOFF_MS]);
    expect(row(w)).toMatchObject({ status: "dead", attempts: 6, responseCode: 400 });
    expect(row(w).error).toBe("100: Invalid parameter [token]"); // the token is scrubbed
    expect(w.graph.fn).toHaveBeenCalledTimes(6);
    const failed = w.timeline.record.mock.calls.filter((c) => (c as unknown as [{ type: string }])[0].type === "capi_failed");
    expect(failed).toHaveLength(1);
    expect(await w.svc.processDue(later(30 * 86_400_000))).toEqual({ claimed: 0, sent: 0 });
  });

  it("a network error counts as a failed attempt", async () => {
    const w = world({ replies: [new Error("ECONNRESET")] });
    await w.svc.enqueueRow("ws1", { eventName: "Lead", contactId: "kf" }, NOW);
    await w.svc.processDue(later(1));
    expect(row(w)).toMatchObject({ status: "failed", attempts: 1, responseCode: null });
    expect(row(w).error).toMatch(/^network: ECONNRESET/);
  });

  it("claim-safe: two overlapping passes send a row once", async () => {
    const w = world();
    await w.svc.enqueueRow("ws1", { eventName: "Lead", contactId: "kf" }, NOW);
    const [a, b] = await Promise.all([w.svc.processDue(later(1)), w.svc.processDue(later(1))]);
    expect(a.claimed + b.claimed).toBe(1);
    expect(w.graph.fn).toHaveBeenCalledTimes(1);
  });

  it("a row whose CAPI was switched off meanwhile becomes skipped, not sent", async () => {
    const w = world();
    await w.svc.enqueueRow("ws1", { eventName: "Lead", contactId: "kf" }, NOW);
    w.prisma.db.capiSettings[0].enabled = false;
    await w.svc.processDue(later(1));
    expect(row(w)).toMatchObject({ status: "skipped", error: "capi_disabled" });
    expect(w.graph.fn).not.toHaveBeenCalled();
  });

  it("manual retry: dead → sent now; a sent row is never re-sent; skipped is re-evaluated", async () => {
    const w = world({ replies: [{ status: 500, body: {} }, { status: 500, body: {} }, { status: 200, body: { events_received: 1 } }] });
    await w.svc.enqueueRow("ws1", { eventName: "Lead", contactId: "kf" }, NOW);
    await w.svc.processDue(later(1));
    w.prisma.db.capiEvent[0].status = "dead";
    const r1 = await w.svc.retry("ws1", row(w).id, later(2));
    expect(r1).toMatchObject({ status: "failed", attempts: 1 });
    const r2 = await w.svc.retry("ws1", row(w).id, later(3));
    expect(r2).toMatchObject({ status: "sent" });
    expect(await rejection(w.svc.retry("ws1", row(w).id))).toEqual({ status: 400, message: "capi.already_sent" });
    expect(await rejection(w.svc.retry("ws2", row(w).id))).toMatchObject({ status: 404 });

    const s = world({ settings: { enabled: false } });
    await s.svc.enqueueRow("ws1", { eventName: "Lead", contactId: "kf" }, NOW);
    expect(row(s).status).toBe("skipped");
    s.prisma.db.capiSettings[0].enabled = true;
    expect(await s.svc.retry("ws1", row(s).id, later(1))).toMatchObject({ status: "sent" });
  });

  it("lists events with contact names and a status filter", async () => {
    const w = world();
    await w.svc.enqueueRow("ws1", { eventName: "Lead", contactId: "kf" }, NOW);
    await w.svc.enqueueRow("ws1", { eventName: "Lead", contactId: "kn" }, NOW);
    const all = await w.svc.listEvents("ws1", {});
    expect(all.total).toBe(2);
    const skipped = await w.svc.listEvents("ws1", { status: "skipped" });
    expect(skipped.items).toEqual([expect.objectContaining({ contactName: "No conv", reason: "no_conversation", status: "skipped" })]);
  });
});

describe("Lead on lifecycle", () => {
  const evt = (to: string | null, contactId = "kf") => ({
    workspaceId: "ws1",
    triggerType: "lifecycle_updated",
    payload: { contact: { id: contactId }, from: "lead", to, conversation: { id: "cf" } },
  });

  it("a move into leadStageKey queues one Lead per contact/touch; other stages or triggers do nothing", async () => {
    const w = world();
    await w.svc.onWorkflowTrigger(evt("hot_lead"));
    await w.svc.onWorkflowTrigger(evt("hot_lead"));
    expect(w.prisma.db.capiEvent).toHaveLength(1);
    expect(row(w)).toMatchObject({ eventName: "Lead", eventId: "lead:kf:none", conversationId: "cf", status: "queued" });

    await w.svc.onWorkflowTrigger(evt("customer"));
    await w.svc.onWorkflowTrigger({ ...evt("hot_lead"), triggerType: "order_created" });
    await w.svc.onWorkflowTrigger(evt(null));
    expect(w.prisma.db.capiEvent).toHaveLength(1);
    expect(WORKFLOW_TRIGGER_EVENT).toBe("workflow.trigger");
  });

  it("does nothing when CAPI is off or no Lead stage is set; never throws", async () => {
    const off = world({ settings: { enabled: false } });
    await off.svc.onWorkflowTrigger(evt("hot_lead"));
    const unset = world({ settings: { leadStageKey: null } });
    await unset.svc.onWorkflowTrigger(evt("hot_lead"));
    expect(off.prisma.db.capiEvent.length + unset.prisma.db.capiEvent.length).toBe(0);
    off.prisma.capiSettings.findUnique.mockRejectedValueOnce(new Error("db"));
    await expect(off.svc.onWorkflowTrigger(evt("hot_lead"))).resolves.toBeUndefined();
  });
});

describe("settings", () => {
  it("the token is write-only: never returned, only hasToken / tokenSource", async () => {
    const w = world({ settings: null });
    expect(await w.svc.settingsDto("ws1")).toMatchObject({ enabled: false, hasToken: false, tokenSource: null, defaultCurrency: "JOD", attributionWindowDays: 7, purchaseOnOrder: true });
    const dto = await w.svc.updateSettings("ws1", {
      enabled: true,
      datasetId: "987654321",
      accessToken: "SECRET-TOKEN-123",
      leadStageKey: "hot_lead",
      defaultCurrency: "usd",
      testEventCode: "TEST75980",
      attributionWindowDays: 28,
    });
    expect(JSON.stringify(dto)).not.toContain("SECRET-TOKEN-123");
    expect(dto).toMatchObject({ enabled: true, datasetId: "987654321", hasToken: true, tokenSource: "settings", leadStageKey: "hot_lead", defaultCurrency: "USD", attributionWindowDays: 28 });
    expect(dto).not.toHaveProperty("accessToken");
    expect(dto).not.toHaveProperty("accessTokenEnc");
    expect(w.prisma.db.capiSettings[0].accessTokenEnc).toBeTruthy();

    // Omitted keeps it; null clears it (then the Meta Ads token is used when present).
    expect(await w.svc.updateSettings("ws1", { enabled: true })).toMatchObject({ hasToken: true });
    w.prisma.db.metaAdsConnection.push({ id: "m", workspaceId: "ws1", tokenEnc: "ADS" });
    expect(await w.svc.updateSettings("ws1", { accessToken: null })).toMatchObject({ hasToken: true, tokenSource: "meta_ads" });
  });

  it("validates fields", async () => {
    const w = world();
    const bad: Array<[Record<string, unknown>, string]> = [
      [{ datasetId: "abc" }, "capi.dataset_invalid"],
      [{ attributionWindowDays: 3 }, "capi.window_invalid"],
      [{ defaultCurrency: "dollar" }, "capi.currency_invalid"],
      [{ testEventCode: "bad code!" }, "capi.test_code_invalid"],
      [{ enabled: "yes" }, "capi.enabled_invalid"],
      [{ leadStageKey: "x y" }, "capi.lead_stage_invalid"],
    ];
    for (const [body, message] of bad) expect(await rejection(w.svc.updateSettings("ws1", body as never))).toEqual({ status: 400, message });
  });

  it("send test event: Purchase with the test code from a real identity, returns Meta's response, writes no outbox row", async () => {
    const w = world({ replies: [{ status: 200, body: { events_received: 1, messages: [], fbtrace_id: "x" } }] });
    const res = await w.svc.sendTest("ws1", { testEventCode: "TEST75980", value: 5 }, NOW);
    expect(res).toMatchObject({ ok: true, status: 200, response: { events_received: 1 }, synthetic: false, testEventCode: "TEST75980" });
    expect(w.graph.calls[0].body).toMatchObject({ test_event_code: "TEST75980", data: [expect.objectContaining({ event_name: "Purchase", action_source: "business_messaging" })] });
    expect(w.prisma.db.capiEvent).toHaveLength(0);

    const err = world({ replies: [{ status: 400, body: { error: { message: "Invalid dataset", code: 100 } } }] });
    expect(await err.svc.sendTest("ws1", { testEventCode: "T1" }, NOW)).toMatchObject({ ok: false, status: 400, error: "100: Invalid dataset" });

    expect(await rejection(w.svc.sendTest("ws1", {}, NOW))).toEqual({ status: 400, message: "capi.test_code_required" });
    const unconfigured = world({ settings: { datasetId: null } });
    expect(await rejection(unconfigured.svc.sendTest("ws1", { testEventCode: "T" }))).toEqual({ status: 400, message: "capi.not_configured" });
  });

  it("send test event falls back to a placeholder identity in an empty workspace", async () => {
    const w = world();
    w.prisma.db.conversation.length = 0;
    const res = await w.svc.sendTest("ws1", { testEventCode: "T1" }, NOW);
    expect(res).toMatchObject({ synthetic: true, event: { messaging_channel: "whatsapp" } });
  });
});
