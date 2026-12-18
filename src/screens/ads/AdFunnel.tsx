import type { CSSProperties } from "react";
import { useFetch } from "@/api/useFetch";
import { Skeleton } from "@/components/Skeleton";
import type { Tx } from "@/lib/tx";
import type { AdsFunnel, FunnelPipeline, FunnelUnavailable, Lang } from "@/lib/types";
import { Banner } from "../channels/channelUi";
import { AdLabelText } from "../inbox/CtwaChip";
import { adsErrorText } from "./adsErrors";
import { adLabel, funnelShare, rangeQueryString } from "./adsModel";

const fmt = (n: number) => new Intl.NumberFormat("en-US").format(n);
export const funnelCell: CSSProperties = { padding: "7px 10px", textAlign: "start" };
export const funnelNumCell: CSSProperties = { ...funnelCell, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };
const head: CSSProperties = { ...funnelCell, fontWeight: 600, whiteSpace: "nowrap" };

/** Header cells of the pipeline columns: "With a ticket", then one per stage in board order. */
export function FunnelHeads({ pipeline, tx, lang }: { pipeline: FunnelPipeline; tx: Tx; lang: Lang }) {
  return (
    <>
      <th
        scope="col"
        style={head}
        title={tx(
          `Customers of these conversations with a ticket in the ${pipeline.name} pipeline.`,
          `عملاء هذه المحادثات الذين لهم تذكرة في مسار ${pipeline.nameAr || pipeline.name}.`,
        )}
      >
        {tx("With a ticket", "لهم تذكرة")}
      </th>
      {pipeline.stages.map((s) => (
        <th
          key={s.id}
          scope="col"
          style={head}
          title={tx("Customers whose ticket reached this stage, even if it moved on or back since.", "العملاء الذين وصلت تذكرتهم إلى هذه المرحلة، حتى لو انتقلت بعدها.")}
        >
          <bdi dir="auto">{lang === "ar" ? s.labelAr || s.label : s.label}</bdi>
        </th>
      ))}
    </>
  );
}

/** A count with its share of the row's conversations. */
function Count({ n, of }: { n: number; of: number }) {
  const share = funnelShare(n, of);
  return (
    <>
      <bdi>{fmt(n)}</bdi>
      {share && (
        <bdi className="muted" style={{ fontSize: 11, marginInlineStart: 6 }}>
          {share}
        </bdi>
      )}
    </>
  );
}

/** Body cells matching FunnelHeads. */
export function FunnelCells({
  pipeline,
  conversations,
  leads,
  reached,
}: {
  pipeline: FunnelPipeline;
  conversations: number;
  leads: number;
  reached: Record<string, number>;
}) {
  return (
    <>
      <td style={funnelNumCell}>
        <Count n={leads} of={conversations} />
      </td>
      {pipeline.stages.map((s) => (
        <td key={s.id} style={funnelNumCell}>
          <Count n={reached[s.id] ?? 0} of={conversations} />
        </td>
      ))}
    </>
  );
}

/** Why a funnel has no stage columns, in words; null when it has them. */
export function funnelUnavailableText(reason: FunnelUnavailable | null, tx: Tx): string | null {
  if (reason === "forbidden") {
    return tx("Pipeline stages are hidden: you don't have permission to view tickets.", "مراحل المسار مخفية: ليست لديك صلاحية لعرض التذاكر.");
  }
  if (reason === "no_pipeline") {
    return tx("Add a pipeline to see how far these customers got.", "أضف مسارًا لمعرفة المرحلة التي وصل إليها هؤلاء العملاء.");
  }
  return null;
}

/**
 * The per-ad pipeline funnel on the Ads overview: each ad's conversations,
 * the customers among them with a ticket, and how many reached each stage.
 * The stages are the workspace's own pipeline, so a sign-up funnel ("Form
 * filled → Invited → Activated") is a pipeline with those stages.
 */
export function AdFunnel({ query, tx, lang, onOpenAd }: { query: { from: string; to: string }; tx: Tx; lang: Lang; onOpenAd: (id: string) => void }) {
  const q = useFetch<AdsFunnel>(`/ad-sources/funnel?${rangeQueryString(query)}`);
  const f = q.data;
  // Nothing to say when no ad started a conversation in the range: the overview's empty state covers it.
  if (f && f.ads.length === 0) return null;
  const note = f ? funnelUnavailableText(f.unavailable, tx) : null;

  return (
    <section
      aria-label={tx("Funnel by ad", "القمع حسب الإعلان")}
      style={{ padding: 16, border: "1px solid var(--line-soft)", borderRadius: 12, background: "var(--bg-1)", display: "grid", gap: 10 }}
    >
      <div>
        <div style={{ fontSize: 13, fontWeight: 650 }}>{tx("Funnel by ad", "القمع حسب الإعلان")}</div>
        <div className="muted" style={{ fontSize: 12, marginBlockStart: 2, lineHeight: 1.5 }}>
          {f?.pipeline
            ? tx(
                `How far each ad's customers got in the ${f.pipeline.name} pipeline. Percentages are of the ad's conversations.`,
                `المرحلة التي وصل إليها عملاء كل إعلان في مسار ${f.pipeline.nameAr || f.pipeline.name}. النسب من محادثات الإعلان.`,
              )
            : tx("How far each ad's customers got in your pipeline.", "المرحلة التي وصل إليها عملاء كل إعلان في مسارك.")}
        </div>
      </div>
      {q.error && !f && <Banner tone="bad">{adsErrorText(q.error, tx)}</Banner>}
      {!f && !q.error && <Skeleton h={96} radius={8} />}
      {f && (
        <>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
              <thead>
                <tr style={{ color: "var(--ink-3)", fontSize: 11.5 }}>
                  <th scope="col" style={head}>{tx("Ad", "الإعلان")}</th>
                  <th scope="col" style={head}>{tx("Conversations", "المحادثات")}</th>
                  {f.pipeline && <FunnelHeads pipeline={f.pipeline} tx={tx} lang={lang} />}
                </tr>
              </thead>
              <tbody>
                {f.ads.map((ad) => (
                  <tr key={ad.id} style={{ borderTop: "1px solid var(--line-soft)" }}>
                    <th scope="row" style={{ ...funnelCell, fontWeight: 600, maxWidth: 280 }}>
                      <button
                        type="button"
                        onClick={() => onOpenAd(ad.id)}
                        style={{
                          all: "unset",
                          cursor: "pointer",
                          display: "block",
                          maxWidth: "100%",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          textDecoration: "underline dotted",
                          textUnderlineOffset: 3,
                        }}
                      >
                        <AdLabelText label={adLabel(ad, tx)} />
                      </button>
                      <div style={{ fontSize: 11, color: "var(--ink-3)", fontWeight: 400 }}>
                        {ad.sourceType === "post" ? tx("Post id", "معرّف المنشور") : tx("Ad id", "معرّف الإعلان")}{" "}
                        <bdi className="mono">{ad.sourceId}</bdi>
                      </div>
                    </th>
                    <td style={funnelNumCell}>
                      <bdi>{fmt(ad.conversations)}</bdi>
                    </td>
                    {f.pipeline && <FunnelCells pipeline={f.pipeline} conversations={ad.conversations} leads={ad.leads} reached={ad.reached} />}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {note && <div className="muted" style={{ fontSize: 12 }}>{note}</div>}
          {f.totalAds > f.ads.length && (
            <div className="muted" style={{ fontSize: 12 }}>
              {tx(`Showing the top ${f.ads.length} of ${f.totalAds} ads.`, `عرض أعلى ${f.ads.length} من ${f.totalAds} إعلانًا.`)}
            </div>
          )}
        </>
      )}
    </section>
  );
}
