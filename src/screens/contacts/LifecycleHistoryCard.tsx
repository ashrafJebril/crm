import { useFetch } from "@/api/useFetch";
import type { Tx } from "@/lib/tx";
import type { Lang } from "@/lib/types";
import { CARD } from "./drawerStyles";
import { lifecycleActorLabel, stageLabel, type LifecycleHistoryRow } from "./lifecycle";
import { useLifecycleStages } from "../inbox/parity/useLifecycleStages";

interface Props {
  tx: Tx;
  lang: Lang;
  contactId: string;
  /** Bump to refetch after a change made elsewhere in the drawer. */
  refreshKey?: number;
}

/** respond.io parity: the contact's lifecycle changes, newest first (who, when, from → to). */
export function LifecycleHistoryCard({ tx, lang, contactId, refreshKey }: Props) {
  const q = useFetch<LifecycleHistoryRow[]>(`/contacts/${contactId}/lifecycle-history`, { key: refreshKey });
  const { stages } = useLifecycleStages();
  const rows = q.data ?? [];
  const label = (key: string | null, name: string | null, emoji: string | null) =>
    key ? (stages ? stageLabel(tx, stages, key) : `${emoji ? `${emoji} ` : ""}${name ?? key}`) : tx("No stage", "بدون مرحلة");
  const fmt = (iso: string) =>
    new Date(iso).toLocaleString(lang === "ar" ? "ar" : "en-US", { dateStyle: "medium", timeStyle: "short" });

  return (
    <div style={CARD}>
      {q.loading && !q.data && <div className="muted" style={{ fontSize: 12 }}>{tx("Loading…", "جارٍ التحميل…")}</div>}
      {q.error && <div style={{ fontSize: 12, color: "var(--bad)" }}>{q.error}</div>}
      {!q.loading && !q.error && rows.length === 0 && (
        <div className="muted" style={{ fontSize: 12 }}>{tx("No lifecycle changes yet.", "لا توجد تغييرات على المرحلة بعد.")}</div>
      )}
      <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
        {rows.map((r) => (
          <li key={r.id} style={{ fontSize: 12.5, display: "grid", gap: 2 }}>
            <span dir="auto">
              {label(r.from, r.fromName, r.fromEmoji)} <span aria-hidden className="muted">{lang === "ar" ? "←" : "→"}</span>{" "}
              <strong>{label(r.to, r.toName, r.toEmoji)}</strong>
            </span>
            <span className="muted" style={{ fontSize: 11 }} dir="auto">
              {lifecycleActorLabel(tx, r.actor)} · {fmt(r.at)}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
