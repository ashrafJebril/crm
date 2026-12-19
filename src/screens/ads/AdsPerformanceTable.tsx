import type { Tx } from "@/lib/tx";
import type { Lang } from "@/lib/types";
import { ADS_LEVELS, levelLabel, performanceRows, type AdsLevel, type Cell, type SalesOverview } from "./adsSales";

const num = (n: number | null) => (n === null ? "—" : new Intl.NumberFormat("en-US").format(n));

function CellView({ cell }: { cell: Cell }) {
  return (
    <span title={cell.title} style={{ color: cell.muted ? "var(--ink-3)" : undefined, fontVariantNumeric: "tabular-nums" }}>
      <bdi>{cell.text}</bdi>
    </span>
  );
}

/**
 * respond.io parity — the Ads performance table: campaign / ad set / ad rows
 * with conversations, spend, orders, revenue, CPA, ROAS, AOV and qualified
 * leads, the "No ad (direct)" row and the total, so revenue matches all orders.
 */
export function AdsPerformanceTable({
  overview,
  level,
  onLevel,
  onOpenAd,
  tx,
  lang,
}: {
  overview: SalesOverview;
  level: AdsLevel;
  onLevel: (l: AdsLevel) => void;
  onOpenAd: (id: string) => void;
  tx: Tx;
  lang: Lang;
}) {
  const rows = performanceRows(overview, level, tx, lang);
  const th = (en: string, ar: string, title?: string) => (
    <th title={title} style={{ textAlign: "start", whiteSpace: "nowrap" }}>
      {tx(en, ar)}
    </th>
  );
  return (
    <section
      aria-label={tx("Ad performance", "أداء الإعلانات")}
      style={{ padding: 16, border: "1px solid var(--line-soft)", borderRadius: 12, background: "var(--bg-1)", display: "grid", gap: 12 }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, justifyContent: "space-between" }}>
        <div style={{ fontWeight: 650, fontSize: 14 }}>{tx("Ad performance", "أداء الإعلانات")}</div>
        <div role="group" aria-label={tx("Level", "المستوى")} style={{ display: "inline-flex", gap: 4 }}>
          {ADS_LEVELS.map((l) => (
            <button key={l} type="button" className={`btn sm ${level === l ? "" : "ghost"}`.trim()} aria-pressed={level === l} onClick={() => onLevel(l)}>
              {levelLabel(l, tx)}
            </button>
          ))}
        </div>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table className="tbl">
          <thead>
            <tr>
              {th("Name", "الاسم")}
              {th("Conversations", "المحادثات")}
              {th("Spend", "الإنفاق")}
              {th("Qualified", "مؤهَّلون", tx("Contacts moved to a qualified lifecycle stage after the ad", "جهات انتقلت لمرحلة مؤهلة بعد الإعلان"))}
              {th("Orders", "الطلبات")}
              {th("Revenue", "الإيرادات")}
              {th("CPA", "تكلفة الطلب", tx("Spend / orders", "الإنفاق ÷ الطلبات"))}
              {th("ROAS", "العائد على الإنفاق", tx("Revenue / spend", "الإيرادات ÷ الإنفاق"))}
              {th("AOV", "متوسط الطلب", tx("Revenue / orders", "الإيرادات ÷ الطلبات"))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={9} className="muted" style={{ textAlign: "center", padding: 18 }}>
                  {tx("No ads or orders in this range.", "لا إعلانات أو طلبات في هذا النطاق.")}
                </td>
              </tr>
            )}
            {rows.map((r) => {
              const strong = r.kind === "total";
              return (
                <tr key={r.key} style={{ fontWeight: strong ? 650 : undefined, background: r.kind === "unattributed" ? "var(--bg-2)" : undefined }}>
                  <td style={{ minWidth: 180 }}>
                    {r.adId ? (
                      <button type="button" className="btn ghost sm" style={{ padding: 0, fontWeight: 600 }} onClick={() => onOpenAd(r.adId!)}>
                        <bdi>{r.name}</bdi>
                      </button>
                    ) : (
                      <bdi>{r.name}</bdi>
                    )}
                    {r.sub && (
                      <div className="muted" style={{ fontSize: 11.5 }}>
                        <bdi>{r.sub}</bdi>
                      </div>
                    )}
                  </td>
                  <td>{num(r.started)}</td>
                  <td><CellView cell={r.spend} /></td>
                  <td>{num(r.qualified)}</td>
                  <td>{num(r.orders)}</td>
                  <td style={{ whiteSpace: "nowrap" }}><bdi>{r.revenue}</bdi></td>
                  <td><CellView cell={r.cpa} /></td>
                  <td><CellView cell={r.roas} /></td>
                  <td><CellView cell={r.aov} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="muted" style={{ fontSize: 11.5 }}>
        {tx(
          "Orders count when paid and are credited to the ad clicked before the order (last touch). Cancelled and refunded orders are excluded.",
          "تُحتسب الطلبات المدفوعة فقط، وتُنسب لآخر إعلان نقرت عليه جهة الاتصال قبل الطلب. الطلبات الملغاة والمستردة لا تُحتسب.",
        )}
      </div>
    </section>
  );
}
