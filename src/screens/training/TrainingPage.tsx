import { useMemo, useRef, useState } from "react";
import { ApiError } from "@/api/client";
import { useFetch } from "@/api/useFetch";
import { useAuth } from "@/auth/context";
import { NO_PERMISSION_AR, NO_PERMISSION_EN, usePermissions } from "@/auth/usePermissions";
import { Toggle } from "@/components/Toggle";
import type { Tx } from "@/lib/tx";
import { formatWhen } from "@/screens/knowledge/knowledgeStatus";
import { ErrorRow, inputStyle } from "@/screens/settings/form";
import { dismissFlag, flagsPath, trainFlag, updateCorrection, type Correction, type Flag, type FlagFilter, type FlagList } from "./trainingApi";
import { errorKey } from "../knowledge/knowledgeErrors";
import { trainingErrorText } from "./trainingErrors";
import { CORRECT_REPLY_MAX, RULE_MAX, flagStatusLabel, keepAfterUpdate, sortFlags } from "./trainingView";

const FILTERS: { id: FlagFilter; en: string; ar: string }[] = [
  { id: "open", en: "Open", ar: "مفتوح" },
  { id: "trained", en: "Trained", ar: "تم التدريب" },
  { id: "dismissed", en: "Dismissed", ar: "تم التجاهل" },
  { id: "all", en: "All", ar: "الكل" },
];

const area: React.CSSProperties = { ...inputStyle, height: "auto", minHeight: 72, padding: "8px 12px", resize: "vertical" };
const cardStyle: React.CSSProperties = { border: "1px solid var(--line-soft)", borderRadius: 12, padding: 14, display: "grid", gap: 10, background: "var(--bg-1)" };
const text: React.CSSProperties = { whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 13 };

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "grid", gap: 2 }}>
      <div className="muted" style={{ fontSize: 11, fontWeight: 600 }}>{label}</div>
      <div dir="auto" style={text}>{children}</div>
    </div>
  );
}

/**
 * The trained part of a card: correct reply, editable rule and on/off switch.
 * The parent keys it by correction id + rule (a toggle only changes updated_at, so it keeps the draft), so a new or server-changed
 * correction starts a fresh draft (and typing is never overwritten mid-edit).
 */
function CorrectionBlock({
  corr, tx, canEdit, onCorrection,
}: {
  corr: Correction;
  tx: Tx;
  canEdit: boolean;
  /** Merge a correction into the latest card state. */
  onCorrection: (c: Correction) => void;
}) {
  const [rule, setRule] = useState(corr.rule);
  const [ruleBusy, setRuleBusy] = useState(false);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ruleDirty = rule.trim() !== "" && rule.trim() !== corr.rule;

  async function saveRule() {
    if (ruleBusy || toggleBusy) return;
    setRuleBusy(true);
    setError(null);
    try {
      onCorrection(await updateCorrection(corr.id, { rule: rule.trim() }));
    } catch (e) {
      setError(trainingErrorText(e, tx));
    } finally {
      setRuleBusy(false);
    }
  }

  async function setEnabled(enabled: boolean) {
    if (toggleBusy || ruleBusy) return;
    setToggleBusy(true);
    setError(null);
    onCorrection({ ...corr, enabled }); // optimistic
    try {
      onCorrection(await updateCorrection(corr.id, { enabled }));
    } catch (e) {
      onCorrection(corr); // roll back
      setError(trainingErrorText(e, tx));
    } finally {
      setToggleBusy(false);
    }
  }

  const ruleLabel = tx("Rule the AI follows", "القاعدة التي يتبعها الذكاء الاصطناعي");
  return (
    <>
      <Field label={tx("Correct reply", "الرد الصحيح")}>{corr.correct_reply}</Field>
      <div style={{ display: "grid", gap: 6 }}>
        <div className="muted" style={{ fontSize: 11, fontWeight: 600 }}>{ruleLabel}</div>
        {canEdit ? (
          <>
            <textarea
              dir="auto"
              style={area}
              value={rule}
              maxLength={RULE_MAX}
              disabled={ruleBusy || toggleBusy}
              aria-label={ruleLabel}
              onChange={(e) => setRule(e.target.value)}
            />
            <div>
              <button type="button" className="btn sm" disabled={!ruleDirty || ruleBusy || toggleBusy} onClick={saveRule}>
                {tx("Save rule", "حفظ القاعدة")}
              </button>
            </div>
          </>
        ) : (
          <div dir="auto" style={text}>{corr.rule}</div>
        )}
        <Toggle on={corr.enabled} disabled={!canEdit || toggleBusy || ruleBusy} label={tx("Apply this correction", "تطبيق هذا التصحيح")} onChange={setEnabled} />
      </div>
      <ErrorRow message={error} />
    </>
  );
}

function FlagCard({
  flag, tx, lang, timeZone, canEdit, onChange, onCorrection, onStale,
}: {
  flag: Flag;
  tx: Tx;
  lang: "en" | "ar";
  timeZone?: string;
  canEdit: boolean;
  onChange: (f: Flag) => void;
  onCorrection: (flagId: string, c: Correction) => void;
  onStale: () => void;
}) {
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState<"train" | "dismiss" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const corr = flag.correction;

  async function run(kind: "train" | "dismiss") {
    if (busy) return;
    setBusy(kind);
    setError(null);
    try {
      onChange(kind === "train" ? await trainFlag(flag.id, reply.trim()) : await dismissFlag(flag.id));
    } catch (e) {
      setError(trainingErrorText(e, tx));
      // Someone else already handled it: show the current state.
      if (errorKey(e) === "training.flag_not_open") onStale();
    } finally {
      setBusy(null);
    }
  }

  const trimmed = reply.trim();

  return (
    <div style={cardStyle} data-flag-id={flag.id}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", fontSize: 12 }} className="muted">
        <span dir="auto">
          {flag.flagged_by_name} · {formatWhen(flag.created_at, lang, timeZone)}
        </span>
        <span>{flagStatusLabel(flag.status, tx)}</span>
      </div>
      <Field label={tx("Customer message", "رسالة العميل")}>{flag.customer_message}</Field>
      <Field label={tx("AI reply", "رد الذكاء الاصطناعي")}>{flag.ai_reply}</Field>
      {flag.reason && <Field label={tx("Reason", "السبب")}>{flag.reason}</Field>}

      {flag.status === "open" && canEdit && (
        <>
          <textarea
            dir="auto"
            style={area}
            value={reply}
            maxLength={CORRECT_REPLY_MAX}
            disabled={!!busy}
            placeholder={tx("What should the reply have been?", "كيف كان يجب أن يكون الرد؟")}
            aria-label={tx("What should the reply have been?", "كيف كان يجب أن يكون الرد؟")}
            onChange={(e) => setReply(e.target.value)}
          />
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" className="btn primary" disabled={!!busy || !trimmed} onClick={() => run("train")}>
              {busy === "train" ? tx("Saving… the AI is learning", "جارٍ الحفظ… الذكاء الاصطناعي يتعلم") : tx("Save", "حفظ")}
            </button>
            <button type="button" className="btn ghost sm" disabled={!!busy} onClick={() => run("dismiss")}>
              {tx("Dismiss", "تجاهل")}
            </button>
            <span className="mono" style={{ fontSize: 11, marginInlineStart: "auto", color: "var(--ink-3)" }}>
              <bdi>{`${reply.length}/${CORRECT_REPLY_MAX}`}</bdi>
            </span>
          </div>
        </>
      )}

      {corr && (
        <CorrectionBlock
          key={`${corr.id}:${corr.rule}`}
          corr={corr}
          tx={tx}
          canEdit={canEdit}
          onCorrection={(c) => onCorrection(flag.id, c)}
        />
      )}
      <ErrorRow message={error} />
    </div>
  );
}

/**
 * Training tab on the Kewy agent screen: the owner reviews AI replies staff
 * flagged, writes the right reply (l drafts a rule from it), dismisses a flag,
 * or edits and switches the saved correction. Viewing needs knowledge.view,
 * changing anything knowledge.update.
 */
export function TrainingPage({ tx, lang }: { tx: Tx; lang: "en" | "ar" }) {
  const { can } = usePermissions();
  const { activeWorkspace } = useAuth();
  const timeZone = activeWorkspace?.timezone ?? undefined;
  const [filter, setFilter] = useState<FlagFilter>("open");
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const canView = can("knowledge.view");
  const q = useFetch<FlagList>(canView ? flagsPath(filter) : null);
  const flags = useMemo(() => sortFlags(q.data?.flags ?? []), [q.data]);

  if (!canView) {
    return (
      <div className="muted" style={{ fontSize: 13 }}>
        {tx(NO_PERMISSION_EN, NO_PERMISSION_AR)}
      </div>
    );
  }
  const canEdit = can("knowledge.update");

  // Swap one card for the server's version; no refetch. A flag that no longer
  // matches the filter (read at call time: a request may outlive a filter change) leaves the list.
  function replace(next: Flag) {
    q.setData((prev) => {
      if (!prev) return prev;
      const keep = keepAfterUpdate(next, filterRef.current);
      return { ...prev, flags: keep ? prev.flags.map((f) => (f.id === next.id ? next : f)) : prev.flags.filter((f) => f.id !== next.id) };
    });
  }

  // Merge a correction into the card as it is now, not as it was when the request began.
  function patchCorrection(flagId: string, c: Correction) {
    q.setData((prev) => (prev ? { ...prev, flags: prev.flags.map((f) => (f.id === flagId ? { ...f, correction: c } : f)) } : prev));
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 820 }}>
      {q.data && !q.data.connected && (
        <div role="status" className="card" style={{ padding: 12, fontSize: 13 }}>
          {tx(
            "This workspace isn't linked to a Kewy AI agent yet. Connect it from the Kewy control panel to train it here.",
            "لم تُربط مساحة العمل هذه بوكيل كيوي الذكاء بعد. اربطها من لوحة تحكم كيوي لتدريبه هنا.",
          )}
        </div>
      )}
      <div className="muted" style={{ fontSize: 13 }}>
        {tx(
          "Replies your team flagged. Write what the AI should have said and it learns a rule from it.",
          "ردود أبلغ عنها فريقك. اكتب ما كان يجب أن يقوله الذكاء الاصطناعي وسيتعلم قاعدة منه.",
        )}
      </div>
      <div role="tablist" aria-label={tx("Filter", "تصفية")} style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {FILTERS.map((f) => (
          <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} className={`btn sm ${filter === f.id ? "primary" : "ghost"}`} onClick={() => setFilter(f.id)}>
            {tx(f.en, f.ar)}
          </button>
        ))}
      </div>
      <ErrorRow message={q.error ? trainingErrorText(new ApiError(q.error, 500), tx) : null} />
      {q.loading && !q.data && <div className="muted" style={{ fontSize: 13 }}>{tx("Loading…", "جارٍ التحميل…")}</div>}
      {q.data && flags.length === 0 && (
        <div className="muted" style={{ fontSize: 13 }}>{tx("Nothing here.", "لا يوجد شيء هنا.")}</div>
      )}
      {flags.map((f) => (
        <FlagCard key={f.id} flag={f} tx={tx} lang={lang} timeZone={timeZone} canEdit={canEdit} onChange={replace} onCorrection={patchCorrection} onStale={() => void q.refetch()} />
      ))}
    </div>
  );
}
