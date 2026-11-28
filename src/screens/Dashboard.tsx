import { memo, useEffect, useMemo, useState } from "react";
import { useTweaks } from "@/tweaks/context";
import { makeTx } from "@/lib/tx";
import { useRoute } from "@/router";
import { PageHeader } from "@/components/PageHeader";
import "@/styles/screens/dashboard.css";
import { ContinueSetupCard } from "@/screens/setup/ContinueSetupCard";
import { Avatar } from "@/components/Avatar";
import { Badge } from "@/components/Badge";
import { AreaChart, Spark } from "@/components/charts";
import {
  IconArrowDown, IconArrowUp, IconBolt, IconChev,
} from "@/icons";
import { useFetch } from "@/api/useFetch";
import { Skeleton } from "@/components/Skeleton";
import {
  ActivitySkeleton,
  CampaignsSkeleton,
  ChannelsSkeleton,
  ChartSkeleton,
} from "./dashboard/DashboardSkeletons";
import { CHANNEL_LABEL } from "@/lib/types";
import { useAuth } from "@/auth/context";
import { usePermissions } from "@/auth/usePermissions";
import type { HomeDto } from "@/lib/homeTypes";
import { firstNameOf, greeting, homeSubtitle } from "./dashboard/greeting";
import { canDismissDay1, showDay1 } from "./home/homeModel";
import { WorkingHome } from "./home/WorkingHome";
import { winRatePercent } from "./dashboard/winRate";
import { chartAxisLabels } from "./dashboard/chartAxis";
import { Day1Home } from "./home/Day1Home";
import type {
  Campaign,
  ConvChannel,
  TicketsDashboardSummary,
} from "@/lib/types";

interface DailyPoint {
  day: string;
  total: number;
  human: number;
}
interface ActivityRow {
  id: string;
  conversationId: string;
  contactId: string;
  contactName: string;
  preview: string;
  channel: string;
  from: string; // "them" | "human"
  at: string;
}

const CHANNEL_ORDER: ConvChannel[] = [
  "whatsapp",
  "instagram",
  "facebook",
  "webchat",
  "l",
];

const CHANNEL_FILL: Record<ConvChannel, string> = {
  whatsapp:  "#25D366",
  instagram: "linear-gradient(90deg, #F58529 0%, #DD2A7B 55%, #8134AF 100%)",
  facebook:  "#1877F2",
  tiktok:    "#000000",
  webchat:   "var(--info)",
  telegram:  "#229ED9",
  l:         "#8b5cf6",
};

const CHANNEL_DOT: Record<ConvChannel, string> = {
  whatsapp:  "#25D366",
  instagram: "linear-gradient(135deg, #F58529, #DD2A7B 55%, #8134AF)",
  facebook:  "#1877F2",
  tiktok:    "#000000",
  webchat:   "var(--info)",
  telegram:  "#229ED9",
  l:         "#8b5cf6",
};

interface DashboardSummary {
  counts: {
    contacts: number;
    conversations: number;
    appointments: number;
    campaigns: number;
    templates: number;
    escalated: number;
    unread: number;
  };
  runningCampaigns: Campaign[];
  /** Days the chart covers: 7 or 30. */
  windowDays?: number;
  daily: DailyPoint[];
  /** Conversations per channel, already limited to what the viewer may see. */
  channels?: { channel: string; count: number }[];
  recentActivity: ActivityRow[];
  deltas: {
    conversationsPct: number;
    conversationsThis7: number;
    conversationsPrev7: number;
  };
}

function relTime(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  return `${d}d`;
}

interface StatTileProps {
  label: string;
  value: string;
  unit?: string;
  delta: string;
  sub: string;
  spark?: number[];
  invert?: boolean;
  /** First-load placeholder: the tile keeps its shape but shows no number. */
  loading?: boolean;
}

function StatTile({ label, value, unit, delta, sub, spark, invert, loading }: StatTileProps) {
  const isEmpty = delta === null || delta === undefined || delta === "";
  const isDown = !isEmpty && delta.startsWith("-");
  const tone = isEmpty ? "muted" : isDown ? (invert ? "" : "down") : "";
  return (
    <div className="stat">
      <div className="label">
        {label}
      </div>
      <div className="value">
        {loading ? (
          <Skeleton h={26} w={96} style={{ margin: "3px 0" }} />
        ) : (
          <>
            {value}
            {unit && <span className="unit">{unit}</span>}
          </>
        )}
      </div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          {!loading && !isEmpty && (
            <span className={`delta ${tone}`.trim()}>
              {isDown ? <IconArrowDown w={11} /> : <IconArrowUp w={11} />}
              {delta}
            </span>
          )}
          <span style={{ fontSize: 11, color: "var(--ink-3)" }}>{sub}</span>
        </div>
        {loading
          ? <Skeleton h={24} w={80} />
          : spark && spark.length > 0 && <Spark values={spark} w={80} h={24} />}
      </div>
    </div>
  );
}

/** How often the greeting is recomputed (morning → afternoon → evening). */
const GREETING_REFRESH_MS = 60_000;

function DashboardImpl() {
  const { t } = useTweaks();
  const [, setRoute] = useRoute();
  const tx = makeTx(t.lang);
  // SP-11: the working home on top (or the Day-1 home while it shows).
  const { user, activeWorkspace } = useAuth();
  const homeQ = useFetch<HomeDto>("/home");
  // SP-11: the Overview below the home reads three permission-gated endpoints.
  const { can } = usePermissions();
  const canSummary = can("reports.view");
  const canTickets = can("tickets.view");
  // Chart window. The server accepts 7 or 30 days.
  const [days, setDays] = useState<7 | 30>(7);
  const home = homeQ.data;
  const workspaceTz = home?.tz ?? activeWorkspace?.timezone ?? null;
  // Re-render the greeting every minute so it follows the part of the day.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), GREETING_REFRESH_MS);
    return () => window.clearInterval(id);
  }, []);
  const {
    data: summary,
    loading: summaryLoading,
    error: summaryError,
  } = useFetch<DashboardSummary>(canSummary ? `/dashboard/summary?days=${days}` : null);
  const { data: ticketsSummary, loading: ticketsLoading } =
    useFetch<TicketsDashboardSummary>(canTickets ? "/tickets/dashboard/summary" : null);

  // `loading` is true for background refetches too (the lists poll), so gate
  // the placeholders on "still waiting for the FIRST response" — otherwise
  // every poll would blink the cards back to skeletons.
  const summaryPending = summaryLoading && !summary;
  const ticketsPending = ticketsLoading && !ticketsSummary;

  const channelStats = useMemo(() => {
    const counts: Record<ConvChannel, number> = {
      whatsapp:  0,
      instagram: 0,
      facebook:  0,
      tiktok:    0,
      webchat:   0,
      telegram:  0,
      l:         0,
    };
    // The summary already carries the per-channel mix, so the dashboard no
    // longer downloads every conversation just to count them.
    for (const c of summary?.channels ?? []) {
      if (c.channel in counts) counts[c.channel as ConvChannel] += c.count;
    }
    const total = CHANNEL_ORDER.reduce((s, ch) => s + counts[ch], 0);
    const rows = CHANNEL_ORDER.map((ch) => {
      const count = counts[ch];
      const pct = total > 0 ? (count / total) * 100 : 0;
      return { channel: ch, count, pct };
      // A channel with nothing in it is noise, not information.
    }).filter((r) => r.count > 0);
    return { counts, total, rows };
  }, [summary]);

  const conversationsValue = summary
    ? summary.counts.conversations.toLocaleString()
    : "0";
  // Sparklines derived from the same 7-day timeseries.
  const totalSpark = (summary?.daily ?? []).map((d) => d.total);

  // Day-of-week labels lined up with summary.daily for the chart x-axis.
  const axisLabels = chartAxisLabels((summary?.daily ?? []).map((d) => d.day));
  const aSeries = (summary?.daily ?? []).map((d) => d.total);
  const bSeries = (summary?.daily ?? []).map((d) => d.human);

  const conversationsDelta = summary
    ? `${summary.deltas.conversationsPct > 0 ? "+" : ""}${summary.deltas.conversationsPct}%`
    : "";

  const recentActivity = summary?.recentActivity ?? [];

  return (
    <div className="dash-page">
      <PageHeader
        title={greeting(now, workspaceTz, firstNameOf(user?.name), t.lang)}
        subtitle={homeSubtitle(activeWorkspace?.name, t.lang)}
        actions={
          <>
            {canSummary && (
              <span role="group" aria-label={tx("Chart range", "نطاق الرسم")} style={{ display: "inline-flex", gap: 4 }}>
                {([7, 30] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    className={`btn ${days === d ? "" : "ghost"}`.trim()}
                    aria-pressed={days === d}
                    onClick={() => setDays(d)}
                  >
                    {tx(`${d} days`, `${d} يومًا`)}
                  </button>
                ))}
              </span>
            )}
            <button className="btn primary" onClick={() => setRoute("campaigns")}>
              <IconBolt w={14} />
              {tx("New campaign", "حملة جديدة")}
            </button>
          </>
        }
      />

      <div className="dash-body">
        {/* SP-20: a skipped onboarding offers "Continue setup" here. */}
        <ContinueSetupCard tx={tx} />
        {/* The setup steps are one line, so the working home (who is waiting,
            what is due) shows with them instead of being hidden behind them. */}
        {home && showDay1(home) && (
          <Day1Home steps={home.day1.steps} tx={tx} canDismiss={canDismissDay1(home)} onDismissed={() => void homeQ.refetch()} />
        )}
        <WorkingHome home={home} loading={homeQ.loading} tx={tx} lang={t.lang} />

        {(canSummary || canTickets) && (
          <h2 style={{ fontSize: 15, margin: "8px 0 0" }}>{tx("Overview", "نظرة عامة")}</h2>
        )}
        {(canSummary || canTickets) && (
        <div className="dash-stats">
          {canSummary && (
          <StatTile
            label={tx("Conversations", "المحادثات")}
            value={conversationsValue}
            delta={conversationsDelta}
            sub={tx("vs prev 7d", "مقارنة بالأسبوع السابق")}
            spark={totalSpark}
            loading={summaryPending}
          />
          )}
          {canSummary && (
          <StatTile
            label={tx("Unread", "غير مقروء")}
            value={summary?.counts.unread.toLocaleString() ?? "0"}
            delta=""
            sub={tx("Across all channels", "عبر جميع القنوات")}
            loading={summaryPending}
          />
          )}
          {canTickets && (
          <StatTile
            label={tx("Pipeline value", "قيمة المبيعات")}
            value={
              ticketsSummary
                ? `${ticketsSummary.currency} ${ticketsSummary.openValue.toLocaleString()}`
                : "0"
            }
            delta=""
            sub={tx("Open tickets", "تذاكر مفتوحة")}
            loading={ticketsPending}
          />
          )}
          {canTickets && (
          <StatTile
            label={tx("Win rate", "نسبة الفوز")}
            value={`${winRatePercent(ticketsSummary)}%`}
            delta=""
            sub={`${ticketsSummary?.wonCount ?? 0} ${tx("won", "ربح")} · ${ticketsSummary?.lostCount ?? 0} ${tx("lost", "خسارة")} · ${tx("all time", "كل الفترة")}`}
            loading={ticketsPending}
          />
          )}
        </div>
        )}

        {canSummary && (
        <div className="dash-row3">
          <div className="card">
            <div className="card-h">
              <div>
                <h3>{tx(`Messages · last ${days} days`, `الرسائل · آخر ${days} يومًا`)}</h3>
                <div className="sub">
                  {summaryPending
                    ? tx("Loading…", "جارٍ التحميل…")
                    : `${aSeries.reduce((n, v) => n + v, 0).toLocaleString()} ${tx("messages", "رسالة")} · ${tx("busiest day", "أكثر يوم")} ${Math.max(0, ...aSeries).toLocaleString()}`}
                </div>
              </div>
              <div style={{ display: "flex", gap: 14, fontSize: 12 }}>
                <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ width: 10, height: 2, background: "var(--accent)" }} /> {tx("All messages", "كل الرسائل")}
                </span>
                <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ width: 10, height: 2, background: "var(--ink-3)" }} /> {tx("Sent by your team", "أرسلها فريقك")}
                </span>
              </div>
            </div>
            <div style={{ padding: "16px 16px 8px" }}>
              {summaryPending ? (
                <ChartSkeleton h={180} />
              ) : (
                <>
                  <AreaChart a={aSeries} b={bSeries} w={680} h={180} fluid />
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginTop: 4,
                      fontFamily: "var(--font-mono)",
                      fontSize: 11,
                      color: "var(--ink-3)",
                    }}
                  >
                    {axisLabels.map((d, i) => (
                      <span key={`${d}-${i}`}>{d}</span>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>


          {canSummary && (
          <div className="card">
            <div className="card-h">
              <div>
                <h3>
                  {tx("Conversations by channel", "المحادثات حسب القناة")}
                </h3>
                <div className="sub">
                  {tx("Where your customers write to you", "من أين يراسلك عملاؤك")}
                </div>
              </div>
            </div>
            <div style={{ padding: "12px 16px 16px" }}>
              {summaryPending ? (
                <ChannelsSkeleton />
              ) : (
                <>
                <div
                  style={{
                    fontSize: 24,
                    fontWeight: 600,
                    letterSpacing: "-0.01em",
                    fontFamily: "var(--font-mono)",
                    lineHeight: 1.1,
                  }}
                >
                  {channelStats.total.toLocaleString()}
                </div>
                <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 2 }}>
                  {tx("Total conversations", "إجمالي المحادثات")}
                </div>

                {summaryError ? (
                  <div
                    style={{
                      marginTop: 14,
                      fontSize: 12,
                      color: "var(--bad)",
                    }}
                  >
                    {summaryError}
                  </div>
                ) : (
                  <div
                    style={{
                      marginTop: 14,
                      display: "flex",
                      height: 10,
                      width: "100%",
                      borderRadius: 999,
                      overflow: "hidden",
                      background: "var(--bg-2)",
                    }}
                  >
                    {channelStats.rows.map((r) =>
                      r.pct > 0 ? (
                        <div
                          key={r.channel}
                          title={`${CHANNEL_LABEL[r.channel]} · ${r.count}`}
                          style={{
                            width: `${r.pct}%`,
                            background: CHANNEL_FILL[r.channel],
                          }}
                        />
                      ) : null,
                    )}
                  </div>
                )}

                <div style={{ marginTop: 14, display: "grid", gap: 8 }}>
                  {channelStats.rows.map((r) => (
                    <div
                      key={r.channel}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        fontSize: 12,
                      }}
                    >
                      <span
                        aria-hidden
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: 999,
                          background: CHANNEL_DOT[r.channel],
                          flexShrink: 0,
                        }}
                      />
                      <span style={{ color: "var(--ink-1)", flex: 1 }}>
                        {CHANNEL_LABEL[r.channel]}
                      </span>
                      <span
                        className="mono"
                        style={{ color: "var(--ink-2)", fontSize: 11 }}
                      >
                        {r.count.toLocaleString()}
                      </span>
                      <span
                        className="mono muted"
                        style={{
                          fontSize: 11,
                          width: 44,
                          textAlign: "end",
                        }}
                      >
                        {r.pct.toFixed(1)}%
                      </span>
                    </div>
                  ))}
                </div>
                </>
              )}
            </div>
          </div>
          )}

          {canSummary && (
          <div className="card">
            <div className="card-h">
              <h3>{tx("Active campaigns", "الحملات النشطة")}</h3>
              <button className="btn ghost sm" onClick={() => setRoute("campaigns")}>
                {tx("All", "الكل")}
                <IconChev w={12} />
              </button>
            </div>
            <div style={{ padding: "4px 6px 12px" }}>
              {summaryPending ? (
                <CampaignsSkeleton />
              ) : summaryError ? (
                <div style={{ padding: 12, fontSize: 12, color: "var(--danger, #c33)" }}>
                  {summaryError}
                </div>
              ) : (
                (summary?.runningCampaigns ?? []).slice(0, 3).map((c) => {
                  const recipients = c.recipients || 0;
                  const readPct = recipients
                    ? Math.round((c.read / recipients) * 100)
                    : 0;
                  const deliveredPct = recipients
                    ? (c.delivered / recipients) * 100
                    : 0;
                  const readMinusReplied = recipients
                    ? ((c.read - c.replied) / recipients) * 100
                    : 0;
                  return (
                    <div
                      key={c.id}
                      style={{ padding: "10px 12px", borderRadius: 8, marginBottom: 4 }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontSize: 13, fontWeight: 500, flex: 1 }}>{c.name}</span>
                        <Badge kind="ok" dot>running</Badge>
                      </div>
                      <div
                        style={{
                          fontSize: 11,
                          color: "var(--ink-3)",
                          marginTop: 4,
                          fontFamily: "var(--font-mono)",
                        }}
                      >
                        {recipients.toLocaleString()} · {readPct}% read · {c.replied} replies
                      </div>
                      <div
                        style={{
                          height: 4,
                          background: "var(--bg-2)",
                          borderRadius: 2,
                          marginTop: 8,
                          overflow: "hidden",
                          display: "flex",
                        }}
                      >
                        <div
                          style={{
                            width: `${deliveredPct}%`,
                            background: "var(--accent)",
                            opacity: 0.6,
                          }}
                        />
                        <div
                          style={{
                            width: `${readMinusReplied}%`,
                            background: "var(--accent)",
                            opacity: 0.3,
                          }}
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
          )}
        </div>
        )}

          {canSummary && (
          <div className="card">
            <div className="card-h">
              <h3>{tx("Live activity", "النشاط المباشر")}</h3>
              <span className="badge accent">
                <span className="dot pulse" />
                {tx("streaming", "مباشر")}
              </span>
            </div>
            <div className="dash-activity" style={{ padding: "4px 6px 12px" }}>
              {summaryPending && <ActivitySkeleton />}
              {!summaryPending && recentActivity.length === 0 && (
                <div
                  className="mono muted"
                  style={{ padding: "12px 12px", fontSize: 11, opacity: 0.7 }}
                >
                  {tx("No recent activity yet.", "لا يوجد نشاط حديث.")}
                </div>
              )}
              {recentActivity.map((row) => {
                const isInbound = row.from === "them";
                const verb = isInbound
                  ? tx("messaged", "راسل")
                  : tx("replied to", "ردّ على");
                return (
                  <div
                    key={row.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "8px 12px",
                      borderRadius: 6,
                    }}
                  >
                    <Avatar name={row.contactName} color="270" size="sm" />
                    <div style={{ fontSize: 13, flex: 1, minWidth: 0 }}>
                      <span style={{ fontWeight: 500 }}>{row.contactName}</span>
                      <span style={{ color: "var(--ink-2)" }}> · {verb} </span>
                      <span
                        style={{
                          color: "var(--ink-3)",
                          display: "block",
                          fontSize: 11,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {row.preview}
                      </span>
                    </div>
                    <span
                      className="mono"
                      style={{
                        fontSize: 11,
                        color: "var(--ink-3)",
                        flex: "0 0 auto",
                      }}
                    >
                      {relTime(row.at)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
          )}
      </div>
    </div>
  );
}

const Dashboard = memo(DashboardImpl);
export default Dashboard;
