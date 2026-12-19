import { getHashParam, setHashParam } from "@/lib/hashState";
import type { Tx } from "@/lib/tx";
import type { AdCard, AdsOverview, Lang } from "@/lib/types";
import { adLabel, adLabelText, formatAdMoney } from "./adsModel";

/**
 * respond.io parity — the Ads report's sales columns (Orders, Revenue, CPA,
 * ROAS, AOV, Qualified), the campaign / ad set / ad level switch and the
 * "no ad" (unattributed) row. Pure: unit-tested in adsSales.test.ts.
 *
 * Money stays per currency: revenue in two currencies shows both, and a ratio
 * that would mix currencies reads "—" with an explanation, never a converted
 * number.
 */

export interface Money {
  amount: number;
  currency: string;
}

/** The fields `GET /ad-sources/overview` adds per ad and per group. */
export interface SalesFields {
  orders: number;
  revenue: Money[];
  cpa: number | null;
  roas: number | null;
  aov: number | null;
  qualified: number;
}

export type SalesAdCard = AdCard & Partial<SalesFields>;

export interface AdGroupRow extends SalesFields {
  key: string;
  level: "campaign" | "adset";
  campaignName: string | null;
  adSetName: string | null;
  adIds: string[];
  started: number;
  spend: Money | null;
  costPerConversation: number | null;
}

export type AdsLevel = "campaign" | "adset" | "ad";
export const ADS_LEVELS: AdsLevel[] = ["campaign", "adset", "ad"];

/** The overview with the parity fields (all optional: an older backend omits them). */
export type SalesOverview = Omit<AdsOverview, "ads" | "totals"> & {
  ads: SalesAdCard[];
  totals: AdsOverview["totals"] & { orders?: number; revenue?: Money[]; qualified?: number };
  level?: AdsLevel;
  groups?: AdGroupRow[];
  unattributed?: { orders: number; revenue: Money[] };
};

export const readLevel = (hash: string): AdsLevel => {
  const v = getHashParam(hash, "level");
  return v === "campaign" || v === "adset" ? v : "ad";
};
export const writeLevel = (hash: string, level: AdsLevel): string => setHashParam(hash, "level", level === "ad" ? null : level);

export function levelLabel(level: AdsLevel, tx: Tx): string {
  if (level === "campaign") return tx("Campaigns", "الحملات");
  if (level === "adset") return tx("Ad sets", "المجموعات الإعلانية");
  return tx("Ads", "الإعلانات");
}

/** "JOD 25.000 · USD 120.00", or "0" when there were no orders. */
export function revenueText(revenue: Money[] | undefined, lang: Lang): string {
  if (!revenue || revenue.length === 0) return "0";
  return revenue.map((m) => formatAdMoney(m.amount, m.currency, lang)).join(" · ");
}

const fmt2 = (n: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 2, minimumFractionDigits: n % 1 === 0 ? 0 : 2 }).format(n);

export interface Cell {
  text: string;
  /** Tooltip explaining an empty value. */
  title?: string;
  muted?: boolean;
}

/** CPA in the spend's currency; "—" with the reason when it cannot be computed. */
export function cpaCell(spend: Money | null, s: Partial<SalesFields>, lang: Lang, tx: Tx): Cell {
  if (s.cpa == null || !spend) {
    const title = !spend ? tx("Spend is Unknown", "الإنفاق غير معروف") : tx("No orders yet", "لا طلبات بعد");
    return { text: "—", title, muted: true };
  }
  return { text: formatAdMoney(s.cpa, spend.currency, lang) };
}

/** ROAS as "1.2×"; "—" when the spend is unknown or the revenue is in another currency. */
export function roasCell(spend: Money | null, s: Partial<SalesFields>, tx: Tx): Cell {
  if (s.roas == null) {
    if (!spend) return { text: "—", title: tx("Spend is Unknown", "الإنفاق غير معروف"), muted: true };
    if ((s.revenue?.length ?? 0) > 0)
      return {
        text: "—",
        title: tx("Revenue is in another currency than the spend", "الإيرادات بعملة مختلفة عن عملة الإنفاق"),
        muted: true,
      };
    return { text: "—", title: tx("No spend", "لا إنفاق"), muted: true };
  }
  return { text: `${fmt2(s.roas)}×` };
}

export function aovCell(s: Partial<SalesFields>, lang: Lang, tx: Tx): Cell {
  if (s.aov == null || !s.revenue || s.revenue.length !== 1) {
    const title =
      (s.revenue?.length ?? 0) > 1 ? tx("Orders in several currencies", "طلبات بأكثر من عملة") : tx("No orders yet", "لا طلبات بعد");
    return { text: "—", title, muted: true };
  }
  return { text: formatAdMoney(s.aov, s.revenue[0].currency, lang) };
}

export function spendCell(spend: Money | null, lang: Lang, tx: Tx): Cell {
  return spend ? { text: formatAdMoney(spend.amount, spend.currency, lang) } : { text: tx("Unknown", "غير معروف"), muted: true };
}

export interface PerformanceRow {
  key: string;
  /** The ad id for `level=ad` rows (opens the ad page). */
  adId: string | null;
  name: string;
  sub: string | null;
  started: number | null;
  spend: Cell;
  orders: number;
  revenue: string;
  cpa: Cell;
  roas: Cell;
  aov: Cell;
  qualified: number | null;
  kind: "row" | "unattributed" | "total";
}

/**
 * The table rows for a level, sorted as the API sent them, then the "no ad"
 * row (orders without an ad touch) and the total row, so Orders and Revenue
 * add up to all paid orders in the range.
 */
export function performanceRows(o: SalesOverview, level: AdsLevel, tx: Tx, lang: Lang): PerformanceRow[] {
  const rows: PerformanceRow[] = [];
  if (level === "ad" || !o.groups) {
    for (const c of o.ads) {
      const s = c as SalesAdCard;
      rows.push({
        key: c.id,
        adId: c.id,
        name: adLabelText(adLabel(c, tx)),
        sub: [c.campaignName, c.adSetName].filter(Boolean).join(" › ") || null,
        started: c.started,
        spend: spendCell(c.spend, lang, tx),
        orders: s.orders ?? 0,
        revenue: revenueText(s.revenue, lang),
        cpa: cpaCell(c.spend, s, lang, tx),
        roas: roasCell(c.spend, s, tx),
        aov: aovCell(s, lang, tx),
        qualified: s.qualified ?? 0,
        kind: "row",
      });
    }
  } else {
    for (const g of o.groups) {
      const name =
        g.level === "campaign"
          ? (g.campaignName ?? tx("Unnamed campaign", "حملة بدون اسم"))
          : (g.adSetName ?? tx("Unnamed ad set", "مجموعة بدون اسم"));
      rows.push({
        key: g.key,
        adId: null,
        name,
        sub:
          g.level === "adset"
            ? (g.campaignName ?? tx("Unnamed campaign", "حملة بدون اسم"))
            : tx(`${g.adIds.length} ads`, `${g.adIds.length} إعلانات`),
        started: g.started,
        spend: spendCell(g.spend, lang, tx),
        orders: g.orders,
        revenue: revenueText(g.revenue, lang),
        cpa: cpaCell(g.spend, g, lang, tx),
        roas: roasCell(g.spend, g, tx),
        aov: aovCell(g, lang, tx),
        qualified: g.qualified,
        kind: "row",
      });
    }
  }
  const dash: Cell = { text: "—", muted: true };
  if (o.unattributed) {
    const u = o.unattributed;
    const aov = u.revenue.length === 1 && u.orders > 0 ? u.revenue[0].amount / u.orders : null;
    rows.push({
      key: "__unattributed",
      adId: null,
      name: tx("No ad (direct)", "بدون إعلان (مباشر)"),
      sub: tx("Orders with no ad touch in the attribution window", "طلبات بدون نقرة إعلان ضمن نافذة الإسناد"),
      started: null,
      spend: dash,
      orders: u.orders,
      revenue: revenueText(u.revenue, lang),
      cpa: dash,
      roas: dash,
      aov: aovCell({ aov, revenue: u.revenue, orders: u.orders }, lang, tx),
      qualified: null,
      kind: "unattributed",
    });
  }
  if (o.totals.orders !== undefined) {
    rows.push({
      key: "__total",
      adId: null,
      name: tx("Total", "الإجمالي"),
      sub: null,
      started: o.totals.started,
      spend: dash,
      orders: o.totals.orders,
      revenue: revenueText(o.totals.revenue, lang),
      cpa: dash,
      roas: dash,
      aov: dash,
      qualified: o.totals.qualified ?? null,
      kind: "total",
    });
  }
  return rows;
}

/** The overview path for a range query and level. */
export const overviewPath = (rangeQs: string, level: AdsLevel) => `/ad-sources/overview?${rangeQs}${level === "ad" ? "" : `&level=${level}`}`;
