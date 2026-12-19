import { Prisma } from "@prisma/client";
import { HttpException } from "@nestjs/common";
import { WORKFLOW_TRIGGER_EVENT } from "../workflows/workflow-events";
import { CapiService } from "./capi.service";
import { OrdersService } from "./orders.service";
import { fakeFetch, makeParityPrisma } from "./test-parity-prisma";

const NOW = new Date("2026-11-20T12:00:00.000Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

function world(opts: { settings?: Record<string, unknown> | null } = {}) {
  const prisma = makeParityPrisma({
    contact: [
      {
        id: "k1",
        workspaceId: "ws1",
        name: "Lona",
        phone: "+962790000001",
        email: null,
        lifecycle: "hot_lead",
        externalSource: null,
        externalId: null,
        lastAdReferralId: null,
      },
      { id: "kx", workspaceId: "ws2", name: "Other", phone: null, email: null, lifecycle: "lead", lastAdReferralId: null },
    ],
    conversation: [
      { id: "cv1", workspaceId: "ws1", contactId: "k1", channel: "whatsapp", channelId: "ch1", updatedAt: daysAgo(1) },
      { id: "cv2", workspaceId: "ws1", contactId: "k1", channel: "whatsapp", channelId: "ch1", updatedAt: daysAgo(2) },
      { id: "cvx", workspaceId: "ws1", contactId: "someone-else", channel: "whatsapp", channelId: "ch1", updatedAt: daysAgo(2) },
    ],
    channel: [{ id: "ch1", workspaceId: "ws1", kind: "whatsapp", provider: "meta", externalId: "pn1", config: { wabaId: "5550001" } }],
    adSource: [{ id: "A", workspaceId: "ws1", sourceType: "ad", sourceId: "120A", adName: "Red abaya", adSetName: "S", campaignName: "C", headline: "H" }],
    adReferral: [],
  } as never);
  if (opts.settings !== null) {
    prisma.db.capiSettings.push({
      workspaceId: "ws1",
      enabled: true,
      datasetId: "123456789",
      accessTokenEnc: "TOKEN-abc",
      leadStageKey: null,
      purchaseOnOrder: true,
      defaultCurrency: "JOD",
      testEventCode: null,
      attributionWindowDays: 7,
      ...(opts.settings ?? {}),
    });
  }
  const touch = (id: string, conversationId: string, when: Date, ctwaClid: string | null = `clid-${id}`) =>
    prisma.db.adReferral.push({
      id,
      workspaceId: "ws1",
      adSourceId: "A",
      conversationId,
      contactId: "k1",
      messageId: `m_${id}`,
      provider: "meta",
      ctwaClid,
      referredAt: when,
    });
  const timeline = { record: jest.fn(async () => ({ id: "e" })) };
  const emitter = { emit: jest.fn() };
  const graph = fakeFetch([{ status: 200, body: { events_received: 1 } }]);
  const capi = new CapiService(prisma as never, timeline as never, graph.fn);
  const svc = new OrdersService(prisma as never, capi, timeline as never, emitter as never);
  return { prisma, svc, capi, timeline, emitter, graph, touch };
}

const user = { type: "user" as const, id: "u1" };

async function rejection(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err) => err,
  );
  expect(e).toBeInstanceOf(HttpException);
  return { status: (e as HttpException).getStatus(), message: ((e as HttpException).getResponse() as { message: string }).message };
}

describe("order attribution (frozen at creation)", () => {
  it("uses the latest referral of the given conversation", async () => {
    const w = world();
    w.touch("r1", "cv1", daysAgo(30)); // old, but it is the conversation's own touch
    w.touch("r2", "cv1", daysAgo(20));
    w.touch("r3", "cv2", daysAgo(1)); // another conversation's newer touch is ignored
    w.prisma.db.contact[0].lastAdReferralId = "r3";
    const o = await w.svc.create("ws1", { contactId: "k1", conversationId: "cv1", value: 35 }, user, NOW);
    expect(o.adReferralId).toBe("r2");
    expect(o.ad).toMatchObject({ adSourceId: "A", adName: "Red abaya" });
  });

  it("falls back to the contact's last touch inside the window", async () => {
    const w = world();
    w.touch("r1", "cv2", daysAgo(6));
    w.prisma.db.contact[0].lastAdReferralId = "r1";
    const o = await w.svc.create("ws1", { contactId: "k1", value: 10 }, user, NOW);
    expect(o.adReferralId).toBe("r1");
  });

  it("a last touch outside the window is direct (null); a 28-day window picks it up", async () => {
    const w = world();
    w.touch("r1", "cv2", daysAgo(10));
    w.prisma.db.contact[0].lastAdReferralId = "r1";
    expect((await w.svc.create("ws1", { contactId: "k1", value: 10 }, user, NOW)).adReferralId).toBeNull();
    w.prisma.db.capiSettings[0].attributionWindowDays = 28;
    expect((await w.svc.create("ws1", { contactId: "k1", value: 10 }, user, NOW)).adReferralId).toBe("r1");
  });

  it("no touch at all → null; a conversation without a referral falls back to the last touch", async () => {
    const w = world();
    expect((await w.svc.create("ws1", { contactId: "k1", conversationId: "cv1", value: 5 }, user, NOW)).adReferralId).toBeNull();
    w.touch("r9", "cv2", daysAgo(2));
    w.prisma.db.contact[0].lastAdReferralId = "r9";
    expect((await w.svc.create("ws1", { contactId: "k1", conversationId: "cv1", value: 5 }, user, NOW)).adReferralId).toBe("r9");
  });

  it("a later click never changes an existing order's attribution", async () => {
    const w = world();
    w.touch("r1", "cv1", daysAgo(2));
    const o = await w.svc.create("ws1", { contactId: "k1", conversationId: "cv1", value: 5 }, user, NOW);
    w.touch("r2", "cv1", daysAgo(0));
    const listed = await w.svc.list("ws1", { contactId: "k1" });
    expect(listed.items.find((x) => x.id === o.id)!.adReferralId).toBe("r1");
  });
});

describe("order create side effects", () => {
  it("records order_created, emits the trigger and queues exactly one CAPI Purchase (event_id = publicId)", async () => {
    const w = world();
    w.touch("r1", "cv1", daysAgo(1));
    const o = await w.svc.create("ws1", { contactId: "k1", conversationId: "cv1", value: 41.5, note: "2 pcs" }, user, NOW);
    expect(o).toMatchObject({ value: 41.5, currency: "JOD", status: "paid", note: "2 pcs", createdByType: "user", createdById: "u1", capiStatus: "queued" });
    expect(w.prisma.db.order[0].value).toBeInstanceOf(Prisma.Decimal);

    expect(w.timeline.record).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "cv1",
        contactId: "k1",
        type: "order_created",
        actor: user,
        data: expect.objectContaining({ orderId: o.id, value: 41.5, currency: "JOD", adName: "Red abaya" }),
      }),
    );
    expect(w.emitter.emit).toHaveBeenCalledWith(WORKFLOW_TRIGGER_EVENT, {
      workspaceId: "ws1",
      triggerType: "order_created",
      payload: expect.objectContaining({
        contact: expect.objectContaining({ id: "k1" }),
        order: { id: o.id, publicId: o.publicId, value: 41.5, currency: "JOD", status: "paid" },
        conversation: expect.objectContaining({ id: "cv1" }),
      }),
    });
    expect(w.prisma.db.capiEvent).toHaveLength(1);
    expect(w.prisma.db.capiEvent[0]).toMatchObject({ eventName: "Purchase", eventId: o.publicId, orderId: o.id, adReferralId: "r1", status: "queued" });
    expect(w.prisma.db.capiEvent[0].payload).toMatchObject({ custom_data: { value: 41.5, currency: "JOD" }, user_data: { ctwa_clid: "clid-r1" } });

    // Queuing the same order again is a no-op (idempotent on event_id).
    await w.capi.enqueue("ws1", { eventName: "Purchase", contactId: "k1", orderId: o.id, eventId: o.publicId });
    expect(w.prisma.db.capiEvent).toHaveLength(1);
  });

  it("without a conversation the timeline event goes on the contact's latest conversation", async () => {
    const w = world();
    await w.svc.create("ws1", { contactId: "k1", value: 3, currency: "usd" }, { type: "ai" }, NOW);
    expect(w.timeline.record).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "cv1", actor: { type: "ai" } }));
    expect(w.prisma.db.order[0]).toMatchObject({ currency: "USD", createdByType: "ai" });
  });

  it("purchaseOnOrder off or no settings → no CAPI row; CAPI disabled → a skipped row", async () => {
    const off = world({ settings: { purchaseOnOrder: false } });
    expect((await off.svc.create("ws1", { contactId: "k1", value: 3 }, user, NOW)).capiStatus).toBeNull();
    expect(off.prisma.db.capiEvent).toHaveLength(0);

    const none = world({ settings: null });
    const o = await none.svc.create("ws1", { contactId: "k1", value: 3 }, user, NOW);
    expect(o.currency).toBe("JOD");
    expect(none.prisma.db.capiEvent).toHaveLength(0);

    const disabled = world({ settings: { enabled: false } });
    expect((await disabled.svc.create("ws1", { contactId: "k1", value: 3 }, user, NOW)).capiStatus).toBe("skipped");
    expect(disabled.prisma.db.capiEvent[0]).toMatchObject({ status: "skipped", error: "capi_disabled" });
  });

  it("a pending order is not sent to CAPI", async () => {
    const w = world();
    await w.svc.create("ws1", { contactId: "k1", value: 3, status: "pending" }, user, NOW);
    expect(w.prisma.db.capiEvent).toHaveLength(0);
  });

  it("validates input", async () => {
    const w = world();
    expect(await rejection(w.svc.create("ws1", { contactId: "k1", value: 0 }, user))).toEqual({ status: 400, message: "orders.value_invalid" });
    expect(await rejection(w.svc.create("ws1", { contactId: "k1", value: Number.NaN }, user))).toMatchObject({ status: 400 });
    expect(await rejection(w.svc.create("ws1", { contactId: "", value: 1 }, user))).toMatchObject({ message: "orders.contact_required" });
    expect(await rejection(w.svc.create("ws1", { contactId: "kx", value: 1 }, user))).toEqual({ status: 404, message: "orders.contact_not_found" });
    expect(await rejection(w.svc.create("ws1", { contactId: "k1", conversationId: "cvx", value: 1 }, user))).toEqual({
      status: 404,
      message: "orders.conversation_not_found",
    });
    expect(await rejection(w.svc.create("ws1", { contactId: "k1", value: 1, currency: "dollars" }, user))).toMatchObject({
      message: "orders.currency_invalid",
    });
    expect(await rejection(w.svc.create("ws1", { contactId: "k1", value: 1, status: "lost" as never }, user))).toMatchObject({
      message: "orders.status_invalid",
    });
  });
});

describe("order status changes", () => {
  it("cancelled / refunded never re-send or touch CAPI", async () => {
    const w = world();
    w.touch("r1", "cv1", daysAgo(1));
    const o = await w.svc.create("ws1", { contactId: "k1", conversationId: "cv1", value: 20 }, user, NOW);
    await w.capi.processDue(NOW);
    expect(w.graph.fn).toHaveBeenCalledTimes(1);
    const before = JSON.stringify(w.prisma.db.capiEvent);

    expect(await w.svc.updateStatus("ws1", o.id, "cancelled")).toMatchObject({ status: "cancelled" });
    expect(await w.svc.update("ws1", o.id, { status: "refunded", note: "returned" })).toMatchObject({ status: "refunded", note: "returned" });
    expect(await w.svc.update("ws1", o.id, { status: "paid" })).toMatchObject({ status: "paid" });
    await w.capi.processDue(new Date(NOW.getTime() + 86_400_000));
    expect(w.graph.fn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(w.prisma.db.capiEvent)).toBe(before);

    expect(await rejection(w.svc.update("ws1", o.id, { status: "nope" }))).toMatchObject({ status: 400 });
    expect(await rejection(w.svc.update("ws2", o.id, { status: "paid" }))).toMatchObject({ status: 404 });
  });
});

describe("order lists", () => {
  it("filters by contact, ad source, status and date range; pages; contact totals are paid only", async () => {
    const w = world();
    w.touch("r1", "cv1", daysAgo(1));
    const a = await w.svc.create("ws1", { contactId: "k1", conversationId: "cv1", value: 10 }, user, daysAgo(0));
    const b = await w.svc.create("ws1", { contactId: "k1", value: 5, currency: "USD" }, user, NOW);
    w.prisma.db.order.find((o: { id: string }) => o.id === b.id)!.createdAt = new Date("2026-10-01T00:00:00.000Z");
    w.prisma.db.order.find((o: { id: string }) => o.id === b.id)!.adReferralId = null;
    await w.svc.update("ws1", b.id, { status: "cancelled" });

    expect((await w.svc.list("ws1", {})).total).toBe(2);
    expect((await w.svc.list("ws1", { adSourceId: "A" })).items.map((x) => x.id)).toEqual([a.id]);
    expect((await w.svc.list("ws1", { status: "cancelled" })).items.map((x) => x.id)).toEqual([b.id]);
    expect((await w.svc.list("ws1", { from: "2026-10-01", to: "2026-10-01" })).items.map((x) => x.id)).toEqual([b.id]);
    expect((await w.svc.list("ws1", { pageSize: 1, page: 2 })).items).toHaveLength(1);
    expect(await rejection(w.svc.list("ws1", { from: "not-a-date" }))).toMatchObject({ status: 400 });

    const mine = await w.svc.listForContact("ws1", "k1");
    expect(mine.items).toHaveLength(2);
    expect(mine.items[0]).toMatchObject({ contactName: "Lona" });
    expect(mine.paidTotals).toEqual([{ currency: "JOD", amount: 10 }]);
    expect(await rejection(w.svc.listForContact("ws1", "kx"))).toMatchObject({ status: 404 });
  });
});
