/**
 * respond.io parity — pure sales figures for the Ads report (orders, revenue,
 * CPA, ROAS, AOV, qualified). Money stays per currency (1/10 000 units);
 * a ratio across two currencies is unknown (null), never converted.
 */
import { round4 } from "./ads-metrics";

export type AdsLevel = "campaign" | "adset" | "ad";

export interface SalesAgg {
  orders: number;
  /** currency → units (1/10 000). */
  revenue: Map<string, number>;
  /** Contact ids. */
  qualified: Set<string>;
}

export interface SalesFigures {
  orders: number;
  revenue: Array<{ amount: number; currency: string }>;
  cpa: number | null;
  roas: number | null;
  aov: number | null;
  qualified: number;
}

export const emptySales = (): SalesAgg => ({ orders: 0, revenue: new Map(), qualified: new Set() });

/** One paid order of `units` in `currency`. */
export function addMoney(agg: SalesAgg, currency: string, units: number): void {
  agg.orders += 1;
  agg.revenue.set(currency, (agg.revenue.get(currency) ?? 0) + units);
}

const fromUnits = (u: number) => round4(u / 10_000);

/**
 * - CPA = spend / orders (null without spend or orders);
 * - ROAS = revenue in the spend's currency / spend (null when the spend is
 *   unknown or 0, or there is revenue only in other currencies);
 * - AOV = revenue / orders when all revenue is in one currency.
 */
export function salesFigures(s: SalesAgg, spend: { amount: number; currency: string } | null): SalesFigures {
  const revenue = [...s.revenue.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, u]) => ({ currency, amount: fromUnits(u) }));
  const cpa = spend && s.orders > 0 ? round4(spend.amount / s.orders) : null;
  let roas: number | null = null;
  if (spend && spend.amount > 0) {
    const same = s.revenue.get(spend.currency);
    if (same !== undefined) roas = round4(fromUnits(same) / spend.amount);
    else if (s.revenue.size === 0) roas = 0;
  }
  const aov = revenue.length === 1 && s.orders > 0 ? round4(revenue[0].amount / s.orders) : null;
  return { orders: s.orders, revenue, cpa, roas, aov, qualified: s.qualified.size };
}

/** The grouping key of an ad at a level (names, as in Ads Manager; unnamed ads group as "—"). */
export function groupKeyOf(level: "campaign" | "adset", campaignName: string | null, adSetName: string | null): string {
  const c = campaignName ?? "—";
  return level === "campaign" ? c : `${c} › ${adSetName ?? "—"}`;
}
