import { useState } from "react";
import { api } from "@/api/client";
import type { Day1Step, Day1StepKey } from "@/lib/homeTypes";
import type { Tx } from "@/lib/tx";
import { day1Progress } from "./homeModel";

const STEP_COPY: Record<Day1StepKey, [string, string]> = {
  connect_channel: ["Connect a channel", "اربط قناة"],
  add_knowledge: ["Teach the AI about your business", "علّم الذكاء الاصطناعي عن نشاطك"],
  invite_team: ["Invite your team", "ادعُ فريقك"],
  set_pipeline: ["Set up your pipeline", "جهّز مسار المبيعات"],
  add_services: ["Add your services", "أضف خدماتك"],
  first_reply: ["Send your first reply", "أرسل أول رد"],
};

interface Props {
  steps: Day1Step[];
  tx: Tx;
  /** Called after the member dismissed the Day-1 home. */
  onDismissed: () => void;
  /** False for super-admin / impersonation sessions: no Dismiss button. */
  canDismiss?: boolean;
}

/**
 * SP-11 Day-1 setup steps, computed from data, until set up or dismissed.
 *
 * One line by default: progress and the next step as a button. The full list
 * opens on request. It used to be a tall card that took the top of the
 * dashboard and replaced the working home; now the two show together.
 */
export function Day1Home({ steps, tx, onDismissed, canDismiss = true }: Props) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const p = day1Progress(steps);
  const next = steps.find((s) => !s.done);
  const dismiss = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await api.post("/home/day1/dismiss");
      onDismissed();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return (
    <section className="card" style={{ padding: "10px 14px" }} aria-label={tx("Get set up", "ابدأ الإعداد")}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <h2 style={{ margin: 0, fontSize: 14 }}>{tx("Get set up", "ابدأ الإعداد")}</h2>
        <span className="mono" style={{ fontSize: 12, color: "var(--ink-3)" }}>
          <bdi>
            {p.done}/{p.total}
          </bdi>{" "}
          {tx("steps done", "خطوات مكتملة")}
        </span>
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={p.pct}
          style={{
            flex: "1 1 120px",
            height: 6,
            borderRadius: 3,
            background: "var(--line)",
            overflow: "hidden",
          }}
        >
          <div style={{ height: "100%", inlineSize: `${p.pct}%`, background: "var(--accent)" }} />
        </div>
        {next && (
          <a className="btn primary sm" href={next.href}>
            {tx("Next:", "التالي:")} {tx(...STEP_COPY[next.key])}
          </a>
        )}
        <button
          type="button"
          className="btn ghost sm"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? tx("Hide steps", "إخفاء الخطوات") : tx("Show all steps", "عرض كل الخطوات")}
        </button>
        {canDismiss && (
          <button type="button" className="btn ghost sm" onClick={() => void dismiss()} disabled={busy}>
            {tx("Dismiss", "إخفاء")}
          </button>
        )}
      </div>
      {failed && (
        <div role="alert" style={{ fontSize: 12, color: "var(--bad)", marginBlockStart: 8 }}>
          {tx("Couldn't hide the setup steps. Try again.", "تعذّر إخفاء خطوات الإعداد. حاول مرة أخرى.")}
        </div>
      )}
      {open && (
        <ol
          style={{
            listStyle: "none",
            margin: "12px 0 4px",
            padding: 0,
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
            gap: 6,
          }}
        >
          {steps.map((s) => {
            const [en, ar] = STEP_COPY[s.key];
            return (
              <li key={s.key} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span
                  aria-hidden
                  style={{
                    inlineSize: 16,
                    blockSize: 16,
                    borderRadius: "50%",
                    border: "1.5px solid var(--accent)",
                    background: s.done ? "var(--accent)" : "transparent",
                    flexShrink: 0,
                  }}
                />
                {s.done ? (
                  <span style={{ color: "var(--ink-3)", textDecoration: "line-through" }}>{tx(en, ar)}</span>
                ) : (
                  <a href={s.href}>{tx(en, ar)}</a>
                )}
                <span style={{ position: "absolute", inlineSize: 1, blockSize: 1, overflow: "hidden", clipPath: "inset(50%)", whiteSpace: "nowrap" }}>
                  {s.done ? tx("Done", "مكتملة") : tx("Not done", "غير مكتملة")}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
