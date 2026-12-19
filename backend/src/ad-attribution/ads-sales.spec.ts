import { Prisma } from "@prisma/client";
import { makeParityPrisma } from "../orders/test-parity-prisma";
import { AdsMetricsService } from "./ads-metrics.service";
import { emptySales, addMoney, groupKeyOf, salesFigures } from "./ads-sales";

/** respond.io parity: orders / revenue / CPA / ROAS / AOV / qualified on the Ads report, plus levels. */

const NOW = new Date("2026-11-10T09:00:00.000Z");
const RANGE = { from: "2026-11-01", to: "2026-11-10" };

function world() {
  const prisma = makeParityPrisma({ workspace: [{ id: "wsA", timezone: "UTC" }] } as never);
  prisma.db.metaAdsConnection.push({
    id: "mac",
    workspaceId: "wsA",
    status: "active",
    tokenEnc: "tok",
    adAccountId: "act_111",
    currency: "USD",
    timezone: "UTC",
    spendBackfilledAt: NOW,
    lastSyncedAt: NOW,
  });
  const ad = (id: string, campaignName: string | null, adSetName: string | null) =>
    prisma.db.adSource.push({
      id,
      workspaceId: "wsA",
      sourceType: "ad",
      sourceId: `src_${id}`,
      adName: `Ad ${id}`,
      adSetName,
      campaignName,
      adAccountId: "act_111",
      mediaId: null,
      mediaUrl: null,
    });
  const touch = (id: string, adSourceId: string, conversationId: string, contactId: string, at: string) =>
    prisma.db.adReferral.push({
      id,
      workspaceId: "wsA",
      adSourceId,
      conversationId,
      contactId,
      messageId: `m_${id}`,
      provider: "meta",
      firstTouch: true,
      referredAt: new Date(at),
    });
  const spend = (adSourceId: string, amount: string) =>
    prisma.db.adSpendDaily.push({
      id: `s_${adSourceId}`,
      workspaceId: "wsA",
      adSourceId,
      adAccountId: "act_111",
      date: new Date("2026-11-05T00:00:00.000Z"),
      spend: new Prisma.Decimal(amount),
      currency: "USD",
      syncedAt: NOW,
    });
  const order = (id: string, adReferralId: string | null, value: string, currency: string, at: string, status = "paid") =>
    prisma.db.order.push({
      id,
      workspaceId: "wsA",
      publicId: `pub_${id}`,
      contactId: "k",
      adReferralId,
      value: new Prisma.Decimal(value),
      currency,
      status,
      createdAt: new Date(at),
    });

  ad("A", "C1", "S1");
  ad("B", "C1", "S2");
  ad("C", "C2", "S3");
  spend("A", "100");
  spend("B", "50");
  spend("C", "20");
  touch("rA0", "A", "cv0", "k0", "2026-10-20T10:00:00.000Z"); // before the range
  touch("rA1", "A", "cv1", "k1", "2026-11-03T10:00:00.000Z");
  touch("rA2", "A", "cv2", "k2", "2026-11-04T10:00:00.000Z");
  touch("rB", "B", "cv3", "k3", "2026-11-05T10:00:00.000Z");
  touch("rC", "C", "cv4", "k4", "2026-11-05T11:00:00.000Z");

  order("o1", "rA1", "60", "USD", "2026-11-03T12:00:00.000Z");
  order("o2", "rA2", "40", "USD", "2026-11-04T12:00:00.000Z");
  order("o0", "rA0", "20", "USD", "2026-11-06T12:00:00.000Z"); // touch outside range, order inside → counts
  order("o3", "rB", "25", "JOD", "2026-11-05T12:00:00.000Z");
  order("o4", null, "30", "USD", "2026-11-06T12:00:00.000Z"); // direct
  order("o6", "gone", "10", "USD", "2026-11-07T12:00:00.000Z"); // pruned referral → unattributed
  order("o5", "rA1", "1000", "USD", "2026-11-07T12:00:00.000Z", "cancelled");
  order("o7", "rA1", "500", "USD", "2026-10-01T12:00:00.000Z"); // outside range

  prisma.db.lifecycleStage.push(
    { id: "st1", workspaceId: "wsA", key: "lead", kind: "active", isDefault: true, archivedAt: null },
    { id: "st2", workspaceId: "wsA", key: "hot_lead", kind: "active", isDefault: false, archivedAt: null },
    { id: "st3", workspaceId: "wsA", key: "churned", kind: "lost", isDefault: false, archivedAt: null },
  );
  const move = (contactId: string, toKey: string, at: string, adReferralId: string | null = null) =>
    prisma.db.contactLifecycleHistory.push({
      id: `h_${contactId}_${toKey}_${at}`,
      workspaceId: "wsA",
      contactId,
      toKey,
      actorType: "user",
      adReferralId,
      createdAt: new Date(at),
    });
  move("k1", "hot_lead", "2026-11-04T09:00:00.000Z"); // after the touch → qualified for A
  move("k2", "hot_lead", "2026-11-03T09:00:00.000Z"); // before the touch → not
  move("k3", "churned", "2026-11-06T09:00:00.000Z"); // lost stage → not
  move("k4", "lead", "2026-11-06T09:00:00.000Z"); // default stage → not
  return { prisma, svc: new AdsMetricsService(prisma as never) };
}

describe("ads sales figures (pure)", () => {
  it("CPA, ROAS and AOV per currency; unknown spend or mixed currencies → null", () => {
    const s = emptySales();
    addMoney(s, "USD", 600_000);
    addMoney(s, "USD", 400_000);
    expect(salesFigures(s, { amount: 50, currency: "USD" })).toEqual({
      orders: 2,
      revenue: [{ currency: "USD", amount: 100 }],
      cpa: 25,
      roas: 2,
      aov: 50,
      qualified: 0,
    });
    expect(salesFigures(s, null)).toMatchObject({ cpa: null, roas: null, aov: 50 });
    expect(salesFigures(s, { amount: 50, currency: "EUR" })).toMatchObject({ roas: null, cpa: 25 });
    addMoney(s, "JOD", 100_000);
    expect(salesFigures(s, { amount: 50, currency: "USD" })).toMatchObject({ roas: 2, aov: null, orders: 3 });
    expect(salesFigures(emptySales(), { amount: 10, currency: "USD" })).toMatchObject({ roas: 0, cpa: null, aov: null });
    expect(salesFigures(emptySales(), { amount: 0, currency: "USD" })).toMatchObject({ roas: null });
    expect(groupKeyOf("campaign", null, "x")).toBe("—");
    expect(groupKeyOf("adset", "C", null)).toBe("C › —");
  });
});

describe("GET /ad-sources/overview: sales", () => {
  it("per-ad orders/revenue/cpa/roas/aov/qualified, unattributed row and totals that match all paid orders", async () => {
    const { svc } = world();
    const o = await svc.overview("wsA", RANGE, NOW);
    const by = Object.fromEntries(o.ads.map((a) => [a.id, a]));
    expect(by.A).toMatchObject({
      started: 2,
      spend: { amount: 100, currency: "USD" },
      orders: 3,
      revenue: [{ currency: "USD", amount: 120 }],
      cpa: 33.3333,
      roas: 1.2,
      aov: 40,
      qualified: 1,
    });
    expect(by.B).toMatchObject({ orders: 1, revenue: [{ currency: "JOD", amount: 25 }], cpa: 50, roas: null, aov: 25, qualified: 0 });
    expect(by.C).toMatchObject({ orders: 0, revenue: [], cpa: null, roas: 0, aov: null, qualified: 0 });
    expect(o.unattributed).toEqual({ orders: 2, revenue: [{ currency: "USD", amount: 40 }] });
    expect(o.totals).toMatchObject({
      orders: 6,
      revenue: [
        { currency: "JOD", amount: 25 },
        { currency: "USD", amount: 160 },
      ],
      qualified: 1,
    });
    // ads + unattributed = all paid orders in the range.
    const adOrders = o.ads.reduce((n, a) => n + a.orders, 0);
    expect(adOrders + o.unattributed.orders).toBe(o.totals.orders);
    expect(o.level).toBe("ad");
    expect(o.groups).toEqual([]);
  });

  it("an ad with orders but no touches or spend in the range still gets a card", async () => {
    const { prisma, svc } = world();
    prisma.db.adSource.push({ id: "D", workspaceId: "wsA", sourceType: "ad", sourceId: "src_D", adAccountId: "act_999" });
    prisma.db.adReferral.push({
      id: "rD",
      workspaceId: "wsA",
      adSourceId: "D",
      conversationId: "cvD",
      contactId: "kD",
      messageId: "m_rD",
      provider: "meta",
      referredAt: new Date("2026-09-01T00:00:00.000Z"),
    });
    prisma.db.order.push({
      id: "oD",
      workspaceId: "wsA",
      publicId: "pub_oD",
      contactId: "kD",
      adReferralId: "rD",
      value: new Prisma.Decimal("15"),
      currency: "USD",
      status: "paid",
      createdAt: new Date("2026-11-08T00:00:00.000Z"),
    });
    const o = await svc.overview("wsA", RANGE, NOW);
    expect(o.ads.find((a) => a.id === "D")).toMatchObject({ started: 0, orders: 1, spend: null, cpa: null, roas: null, aov: 15 });
  });

  it("a history row that names a touch of the ad qualifies the contact even before the touch time", async () => {
    const { prisma, svc } = world();
    prisma.db.contactLifecycleHistory.push({
      id: "hx",
      workspaceId: "wsA",
      contactId: "k2",
      toKey: "hot_lead",
      actorType: "ai",
      adReferralId: "rA2",
      createdAt: new Date("2026-11-02T00:00:00.000Z"),
    });
    const o = await svc.overview("wsA", RANGE, NOW);
    expect(o.ads.find((a) => a.id === "A")!.qualified).toBe(2);
  });

  it("level=campaign groups ads by campaign name with distinct conversations and summed spend/sales", async () => {
    const { svc } = world();
    const o = await svc.overview("wsA", { ...RANGE, level: "campaign" }, NOW);
    expect(o.level).toBe("campaign");
    const c1 = o.groups.find((g) => g.key === "C1")!;
    expect(c1).toMatchObject({
      level: "campaign",
      campaignName: "C1",
      adSetName: null,
      started: 3,
      spend: { amount: 150, currency: "USD" },
      costPerConversation: 50,
      orders: 4,
      revenue: [
        { currency: "JOD", amount: 25 },
        { currency: "USD", amount: 120 },
      ],
      cpa: 37.5,
      roas: 0.8,
      aov: null,
      qualified: 1,
    });
    expect(c1.adIds.sort()).toEqual(["A", "B"]);
    expect(o.groups.find((g) => g.key === "C2")).toMatchObject({ started: 1, orders: 0, spend: { amount: 20, currency: "USD" } });
    expect(o.ads).toHaveLength(3); // the ad cards stay available for drill-down
  });

  it("level=adset groups by campaign + ad set; an unknown level falls back to ad", async () => {
    const { svc } = world();
    const o = await svc.overview("wsA", { ...RANGE, level: "adset" }, NOW);
    expect(o.groups.map((g) => g.key).sort()).toEqual(["C1 › S1", "C1 › S2", "C2 › S3"]);
    expect(o.groups.find((g) => g.key === "C1 › S1")).toMatchObject({ adSetName: "S1", orders: 3, qualified: 1 });
    const x = await svc.overview("wsA", { ...RANGE, level: "bogus" }, NOW);
    expect(x.level).toBe("ad");
  });

  it("is independent of conversation state (closed conversations still count)", async () => {
    const { prisma, svc } = world();
    prisma.db.conversation.push({ id: "cv1", workspaceId: "wsA", status: "closed", contactId: "k1" });
    const o = await svc.overview("wsA", RANGE, NOW);
    expect(o.ads.find((a) => a.id === "A")!.orders).toBe(3);
  });

  it("GET /ad-sources/:id carries the same sales figures", async () => {
    const { svc } = world();
    const c = await svc.detail("wsA", "A", RANGE, NOW);
    expect(c).toMatchObject({ orders: 3, revenue: [{ currency: "USD", amount: 120 }], roas: 1.2, qualified: 1 });
  });
});
