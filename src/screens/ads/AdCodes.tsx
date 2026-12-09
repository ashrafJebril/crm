import { useEffect, useState, type FormEvent } from "react";
import { useFetch } from "@/api/useFetch";
import { Skeleton } from "@/components/Skeleton";
import type { Tx } from "@/lib/tx";
import type { AdCodesReport, Lang } from "@/lib/types";
import { useHashParam } from "@/lib/useHashParam";
import { channelLabel } from "@/shell/recordFields";
import { Banner, ErrorText } from "../channels/channelUi";
import { FunnelCells, FunnelHeads, funnelUnavailableText } from "./AdFunnel";
import { adsErrorText } from "./adsErrors";
import { AD_CODES_MAX, channelCounts, codesQueryString, parseCodesInput, readSavedCodes, saveCodes } from "./adsModel";

const fmt = (n: number) => new Intl.NumberFormat("en-US").format(n);
const cell = { padding: "7px 10px", textAlign: "start" as const };
const numCell = { ...cell, fontVariantNumeric: "tabular-nums" as const };

/**
 * Message codes on the Ads overview: conversations whose first customer
 * message carried a code (`K1`) from an ad's pre-filled text. It covers the
 * conversations that arrive with no ad referral (a plain link, an old thread),
 * and shows how far those customers got in the pipeline.
 *
 * The codes live in the hash (`#/ads?codes=K1,K2`), so a link shares the
 * report; the last list used is remembered in this browser.
 */
export function AdCodes({ query, tx, lang }: { query: { from: string; to: string }; tx: Tx; lang: Lang }) {
  const [param, setParam] = useHashParam("codes");
  // The hash wins; without one, the list last used in this browser.
  const active = parseCodesInput(param ?? readSavedCodes()) ?? [];
  const activeKey = active.join(",");
  const [draft, setDraft] = useState(activeKey.replace(/,/g, ", "));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    setDraft(activeKey.replace(/,/g, ", "));
    setInvalid(false);
  }, [activeKey]);

  const q = useFetch<AdCodesReport>(active.length ? `/ad-sources/codes?${codesQueryString(query, active)}` : null);
  const report = q.data;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const codes = parseCodesInput(draft);
    if (!codes) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    // An emptied list also clears the saved one, so it is not read back.
    saveCodes(codes);
    setParam(codes.length ? codes.join(",") : null);
  };

  return (
    <section
      aria-label={tx("Message codes", "أكواد الرسائل")}
      style={{ padding: 16, border: "1px solid var(--line-soft)", borderRadius: 12, background: "var(--bg-1)", display: "grid", gap: 10 }}
    >
      <div>
        <div style={{ fontSize: 13, fontWeight: 650 }}>{tx("Message codes", "أكواد الرسائل")}</div>
        <div className="muted" style={{ fontSize: 12, marginBlockStart: 2, lineHeight: 1.5 }}>
          {tx(
            "Put a short code, such as K1, in each ad's pre-filled message. This counts the conversations whose first customer message carried the code, on any channel, including Messenger and Instagram.",
            "ضع رمزًا قصيرًا مثل K1 في الرسالة الجاهزة لكل إعلان. يُحتسب هنا عدد المحادثات التي حملت رسالة العميل الأولى فيها الرمز، على أي قناة، بما فيها ماسنجر وإنستغرام.",
          )}
        </div>
      </div>

      <form onSubmit={submit} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <input
          type="text"
          dir="ltr"
          aria-label={tx("Codes to count", "الرموز المراد احتسابها")}
          aria-invalid={invalid}
          placeholder="K1, K2, K3"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setInvalid(false);
          }}
          style={{ flex: "1 1 220px", maxWidth: 420 }}
        />
        <button type="submit" className="btn sm">
          {tx("Count", "احتساب")}
        </button>
      </form>
      {invalid && (
        <ErrorText>
          {tx(
            `Use up to ${AD_CODES_MAX} codes of 2 to 20 letters, digits or hyphens, separated by commas.`,
            `استخدم حتى ${AD_CODES_MAX} رمزًا، كل رمز من 2 إلى 20 حرفًا لاتينيًا أو رقمًا أو شرطة، مفصولة بفواصل.`,
          )}
        </ErrorText>
      )}

      {active.length > 0 && q.error && !report && <Banner tone="bad">{adsErrorText(q.error, tx)}</Banner>}
      {active.length > 0 && !report && !q.error && <Skeleton h={72} radius={8} />}

      {active.length > 0 && report && (
        <>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
              <thead>
                <tr style={{ color: "var(--ink-3)", fontSize: 11.5 }}>
                  <th scope="col" style={{ ...cell, fontWeight: 600 }}>{tx("Code", "الرمز")}</th>
                  <th scope="col" style={{ ...cell, fontWeight: 600 }}>{tx("Conversations", "المحادثات")}</th>
                  <th
                    scope="col"
                    style={{ ...cell, fontWeight: 600 }}
                    title={tx(
                      "Of these, the conversations that also arrived with an ad referral.",
                      "من هذه المحادثات، ما وصل أيضًا مع إحالة من إعلان.",
                    )}
                  >
                    {tx("With an ad referral", "مع إحالة من إعلان")}
                  </th>
                  <th scope="col" style={{ ...cell, fontWeight: 600 }}>{tx("Channels", "القنوات")}</th>
                  {report.pipeline && <FunnelHeads pipeline={report.pipeline} tx={tx} lang={lang} />}
                </tr>
              </thead>
              <tbody>
                {report.codes.map((row) => (
                  <tr key={row.code} style={{ borderTop: "1px solid var(--line-soft)" }}>
                    <th scope="row" style={{ ...cell, fontWeight: 650 }}>
                      <bdi className="mono">{row.code}</bdi>
                    </th>
                    <td style={numCell}>
                      <bdi>{fmt(row.conversations)}</bdi>
                    </td>
                    <td style={numCell}>
                      <bdi>{fmt(row.fromAds)}</bdi>
                    </td>
                    <td style={{ ...cell, color: "var(--ink-2)" }}>
                      {row.conversations === 0
                        ? <span className="muted">{tx("None in this range", "لا شيء في هذا النطاق")}</span>
                        : channelCounts(row.byChannel).map(([channel, count], i) => (
                            <span key={channel}>
                              {i > 0 && " · "}
                              {channelLabel(channel, lang)} <bdi>{fmt(count)}</bdi>
                            </span>
                          ))}
                    </td>
                    {report.pipeline && (
                      <FunnelCells pipeline={report.pipeline} conversations={row.conversations} leads={row.leads} reached={row.reached} />
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {funnelUnavailableText(report.unavailable, tx) && (
            <div className="muted" style={{ fontSize: 12 }}>{funnelUnavailableText(report.unavailable, tx)}</div>
          )}
          {report.truncated && (
            <Banner tone="info">
              {tx(
                "Too many messages matched to read them all, so these counts may be low. Pick a shorter range.",
                "عدد الرسائل المطابقة أكبر من أن يُقرأ كاملًا، فقد تكون هذه الأعداد أقل من الفعلي. اختر نطاقًا أقصر.",
              )}
            </Banner>
          )}
        </>
      )}
    </section>
  );
}
