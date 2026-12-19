import { describe, expect, it } from "vitest";
import { makeTx } from "@/lib/tx";
import {
  aovCell,
  cpaCell,
  levelLabel,
  overviewPath,
  performanceRows,
  readLevel,
  revenueText,
  roasCell,
  writeLevel,
  type SalesOverview,
} from "./adsSales";

const en = makeTx("en");
const ar = makeTx("ar");
const ARABIC = /[؀-ۿ]/;

const card = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  sourceId: `src_${id}`,
  sourceType: "ad",
  headline: null,
  body: null,
  adName: `Ad ${id}`,
  adSetName: "S1",
  campaignName: "C1",
  namesFrom: null,
  mediaType: null,
  imageUrl: null,
  sourceUrl: null,
  adAccountId: "act_1",
  firstReferredAt: null,
  lastReferredAt: null,
  started: 2,
  spend: { amount: 100, currency: "USD" },
  costPerConversation: 50,
  orders: 3,
  revenue: [{ amount: 120, currency: "USD" }],
  cpa: 33.3333,
  roas: 1.2,
  aov: 40,
  qualified: 1,
  ...over,
});

const overview = (over: Partial<SalesOverview> = {}): SalesOverview =>
  ({
    range: { from: "2026-11-01", to: "2026-11-10", tz: "UTC", spendCoverage: null },
    connection: null,
    daily: [],
    ads: [card("A"), card("B", { spend: null, orders: 0, revenue: [], cpa: null, roas: null, aov: null, qualified: 0, started: 1 })],
    totalAds: 2,
    everReferred: true,
    totals: { started: 3, byCurrency: [], orders: 5, revenue: [{ amount: 160, currency: "USD" }], qualified: 1 },
    unattributed: { orders: 2, revenue: [{ amount: 40, currency: "USD" }] },
    level: "ad",
    groups: [],
    ...over,
  }) as unknown as SalesOverview;

describe("ads sales view-model", () => {
  it("level in the hash; ad is the default and writes no key", () => {
    expect(readLevel("#/ads?level=campaign")).toBe("campaign");
    expect(readLevel("#/ads?level=adset")).toBe("adset");
    expect(readLevel("#/ads?level=nope")).toBe("ad");
    expect(writeLevel("#/ads?level=campaign", "ad")).not.toContain("level");
    expect(writeLevel("#/ads", "adset")).toContain("level=adset");
    expect(overviewPath("from=a&to=b", "ad")).toBe("/ad-sources/overview?from=a&to=b");
    expect(overviewPath("from=a&to=b", "campaign")).toBe("/ad-sources/overview?from=a&to=b&level=campaign");
    for (const l of ["campaign", "adset", "ad"] as const) expect(levelLabel(l, ar)).toMatch(ARABIC);
  });

  it("revenue per currency, never summed across currencies", () => {
    expect(revenueText([], "en")).toBe("0");
    expect(revenueText([{ amount: 25, currency: "JOD" }, { amount: 120, currency: "USD" }], "en")).toBe("JOD 25.000 · USD 120.00");
  });

  it("CPA / ROAS / AOV cells explain an empty value instead of showing 0", () => {
    expect(cpaCell({ amount: 100, currency: "USD" }, { cpa: 33.3333 }, "en", en).text).toBe("USD 33.33");
    expect(cpaCell(null, { cpa: null }, "en", en)).toMatchObject({ text: "—", title: "Spend is Unknown", muted: true });
    expect(cpaCell({ amount: 1, currency: "USD" }, { cpa: null }, "en", en).title).toBe("No orders yet");
    expect(roasCell({ amount: 100, currency: "USD" }, { roas: 1.2 }, en).text).toBe("1.20×");
    expect(roasCell({ amount: 100, currency: "USD" }, { roas: 4 }, en).text).toBe("4×");
    expect(roasCell({ amount: 100, currency: "USD" }, { roas: null, revenue: [{ amount: 5, currency: "JOD" }] }, en).title).toMatch(/another currency/);
    expect(roasCell(null, { roas: null }, ar).title).toMatch(ARABIC);
    expect(aovCell({ aov: 40, revenue: [{ amount: 120, currency: "USD" }] }, "en", en).text).toBe("USD 40.00");
    expect(aovCell({ aov: null, revenue: [{ amount: 1, currency: "USD" }, { amount: 1, currency: "JOD" }] }, "en", en).title).toMatch(/several/);
  });

  it("ad rows, then the no-ad row and the total, so orders add up", () => {
    const rows = performanceRows(overview(), "ad", en, "en");
    expect(rows.map((r) => [r.key, r.kind])).toEqual([
      ["A", "row"],
      ["B", "row"],
      ["__unattributed", "unattributed"],
      ["__total", "total"],
    ]);
    expect(rows[0]).toMatchObject({ adId: "A", name: "Ad A", sub: "C1 › S1", orders: 3, revenue: "USD 120.00", qualified: 1 });
    expect(rows[1].spend).toMatchObject({ text: "Unknown", muted: true });
    expect(rows[2]).toMatchObject({ name: "No ad (direct)", orders: 2, revenue: "USD 40.00", started: null });
    expect(rows[2].aov.text).toBe("USD 20.00");
    const sum = rows.filter((r) => r.kind !== "total").reduce((n, r) => n + r.orders, 0);
    expect(sum).toBe(rows[3].orders);
  });

  it("campaign and ad set rows come from groups", () => {
    const o = overview({
      level: "campaign",
      groups: [
        {
          key: "C1",
          level: "campaign",
          campaignName: "C1",
          adSetName: null,
          adIds: ["A", "B"],
          started: 3,
          spend: { amount: 150, currency: "USD" },
          costPerConversation: 50,
          orders: 3,
          revenue: [{ amount: 120, currency: "USD" }],
          cpa: 50,
          roas: 0.8,
          aov: 40,
          qualified: 1,
        },
        { key: "—", level: "campaign", campaignName: null, adSetName: null, adIds: ["Z"], started: 1, spend: null, costPerConversation: null, orders: 0, revenue: [], cpa: null, roas: null, aov: null, qualified: 0 },
      ],
    });
    const rows = performanceRows(o, "campaign", ar, "ar");
    expect(rows[0]).toMatchObject({ key: "C1", adId: null, name: "C1", orders: 3 });
    expect(rows[0].roas.text).toBe("0.80×");
    expect(rows[1].name).toMatch(ARABIC);
    const adset = performanceRows(
      overview({ groups: [{ ...o.groups![0], key: "C1 › S1", level: "adset", adSetName: "S1" }] }),
      "adset",
      en,
      "en",
    );
    expect(adset[0]).toMatchObject({ name: "S1", sub: "C1" });
  });

  it("an older backend without sales fields still renders (zeros, no extra rows)", () => {
    const o = overview({ unattributed: undefined, groups: undefined });
    (o.totals as { orders?: number }).orders = undefined;
    const rows = performanceRows({ ...o, ads: [card("A", { orders: undefined, revenue: undefined, qualified: undefined })] } as never, "ad", en, "en");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ orders: 0, revenue: "0", qualified: 0 });
  });
});
