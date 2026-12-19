import { useState } from "react";
import { useFetch, useMutation } from "@/api/useFetch";
import { api } from "@/api/client";
import type { Tx } from "@/lib/tx";
import { Badge } from "@/components/Badge";
import type { BadgeKind } from "@/components/Badge";
import { useToast } from "@/components/Toast";
import type { WorkflowRun, WorkflowRunsPage } from "./types";
import { orderedStepIds } from "./graph";
import { stepLabel } from "./systemWorkflow";

type RunStatus = WorkflowRun["status"];

const STATUS_KIND: Record<RunStatus, BadgeKind> = {
  running: "info",
  waiting: "warn",
  completed: "ok",
  failed: "bad",
  cancelled: "",
};

const STATUS_LABEL: Record<RunStatus, [string, string]> = {
  running: ["running", "قيد التشغيل"],
  waiting: ["waiting", "في الانتظار"],
  completed: ["completed", "مكتمل"],
  failed: ["failed", "فشل"],
  cancelled: ["cancelled", "ملغى"],
};

const END_REASON: Record<string, [string, string]> = {
  completed: ["Finished", "انتهى"],
  failed: ["Failed", "فشل"],
  error: ["Error", "خطأ"],
  stopped: ["Workflow stopped", "أُوقفت الأتمتة"],
  manual_stop: ["Stopped by a team member", "أوقفه موظف"],
  exit_condition: ["Exit condition met", "تحقق شرط الخروج"],
  lifetime_cap: ["Reached the 7-day limit", "بلغ حد الأيام السبعة"],
  failure_branch: ["Ended on an empty Failure lane", "انتهى في مسار فشل فارغ"],
  workflow_inactive: ["Workflow switched off", "أُوقفت الأتمتة"],
  deactivated: ["Workflow switched off", "أُوقفت الأتمتة"],
};

export const endReasonLabel = (reason: string, tx: Tx) => {
  const l = END_REASON[reason];
  return l ? tx(l[0], l[1]) : reason.replace(/_/g, " ");
};

const PAGE = 25;

export function ExecutionsTab({ workflowId, tx, lang, canStop = true, onChanged }: { workflowId: string; tx: Tx; lang: "en" | "ar"; canStop?: boolean; onChanged?: () => void }) {
  const { toast } = useToast();
  const [status, setStatus] = useState<"" | RunStatus>("");
  const [contactId, setContactId] = useState<string>("");
  const [contactName, setContactName] = useState<string>("");
  const [offset, setOffset] = useState(0);
  const qs = new URLSearchParams({ paged: "1", limit: String(PAGE), offset: String(offset) });
  if (status) qs.set("status", status);
  if (contactId) qs.set("contactId", contactId);
  const { data, loading, refetch } = useFetch<WorkflowRunsPage | WorkflowRun[]>(`/workflows/${workflowId}/runs?${qs.toString()}`);
  // An older server answers with the plain list (last 50).
  const runs: WorkflowRun[] = Array.isArray(data) ? data : (data?.items ?? []);
  const total = Array.isArray(data) ? data.length : (data?.total ?? 0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = runs.find((r) => r.id === selectedId) ?? null;
  const stopMut = useMutation<string, { ok: boolean }>((runId) => api.post(`/workflows/runs/${runId}/stop`));

  const filterContact = (id: string | null | undefined, name: string) => {
    if (!id) return;
    setContactId(id);
    setContactName(name);
    setOffset(0);
  };

  async function stop(runId: string) {
    try {
      await stopMut.mutate(runId);
      toast(tx("Run stopped", "تم إيقاف التشغيل"), "info");
      await refetch();
      onChanged?.();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  const order = selected ? orderedStepIds(selected.stepsSnapshot) : [];
  const fmt = (s: string) => new Date(s).toLocaleString(lang === "ar" ? "ar" : "en");

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <div className="wf-runs-bar">
        <select
          className="wf-input"
          style={{ width: 170 }}
          aria-label={tx("Status", "الحالة")}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as "" | RunStatus);
            setOffset(0);
          }}
        >
          <option value="">{tx("All statuses", "كل الحالات")}</option>
          {(Object.keys(STATUS_LABEL) as RunStatus[]).map((s) => (
            <option key={s} value={s}>
              {tx(...STATUS_LABEL[s])}
            </option>
          ))}
        </select>
        {contactId ? (
          <span className="wf-chip on">
            {tx("Contact:", "جهة الاتصال:")} {contactName || contactId}
            <button type="button" className="btn icon ghost sm" aria-label={tx("Clear contact filter", "إلغاء فلتر جهة الاتصال")} onClick={() => {
                setContactId("");
                setContactName("");
                setOffset(0);
              }}>
              ✕
            </button>
          </span>
        ) : (
          <span className="wf-hint">{tx("Click a contact name to see only their runs.", "انقر اسم جهة اتصال لعرض تشغيلاتها فقط.")}</span>
        )}
        <span style={{ flex: 1 }} />
        <span className="wf-hint mono">
          {total === 0 ? "0" : `${offset + 1}–${Math.min(offset + runs.length, total)}`} / {total}
        </span>
        <button type="button" className="btn sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
          {tx("Previous", "السابق")}
        </button>
        <button type="button" className="btn sm" disabled={offset + runs.length >= total || Array.isArray(data)} onClick={() => setOffset(offset + PAGE)}>
          {tx("Next", "التالي")}
        </button>
      </div>
      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        <div style={{ width: "44%", overflowY: "auto", borderInlineEnd: "1px solid var(--line-soft)" }}>
          {loading && runs.length === 0 && (
            <div className="muted" style={{ padding: 16 }}>
              {tx("Loading…", "جارٍ التحميل…")}
            </div>
          )}
          {!loading && runs.length === 0 && (
            <div className="muted" style={{ padding: 16 }}>
              {tx("No runs yet.", "لا توجد عمليات تشغيل بعد.")}
            </div>
          )}
          {runs.map((r) => (
            <div
              key={r.id}
              role="button"
              tabIndex={0}
              onClick={() => setSelectedId(r.id)}
              onKeyDown={(e) => e.key === "Enter" && setSelectedId(r.id)}
              className="wf-run-row"
              aria-selected={selectedId === r.id}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <Badge kind={STATUS_KIND[r.status]}>{tx(...STATUS_LABEL[r.status])}</Badge>
                {r.contact ? (
                  <button
                    type="button"
                    className="wf-link"
                    onClick={(e) => {
                      e.stopPropagation();
                      filterContact(r.contact?.id, r.contact?.name ?? "");
                    }}
                  >
                    {r.contact.name || tx("Unnamed contact", "جهة اتصال بلا اسم")}
                  </button>
                ) : (
                  <span className="muted" style={{ fontSize: 12 }}>
                    {tx("No contact", "بلا جهة اتصال")}
                  </span>
                )}
                {r.isTest && (
                  <span className="muted" style={{ fontSize: 11 }}>
                    {tx("test", "اختبار")}
                  </span>
                )}
              </div>
              <div className="muted" style={{ fontSize: 11, marginTop: 4, display: "flex", gap: 8, justifyContent: "space-between" }}>
                <span>{fmt(r.startedAt)}</span>
                {r.endReason && <span>{endReasonLabel(r.endReason, tx)}</span>}
              </div>
            </div>
          ))}
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: 16 }}>
          {!selected ? (
            <div className="muted">{tx("Select a run to see its details.", "اختر عملية تشغيل لعرض تفاصيلها.")}</div>
          ) : (
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
                <Badge kind={STATUS_KIND[selected.status]}>{tx(...STATUS_LABEL[selected.status])}</Badge>
                {selected.endReason && <span className="wf-hint">{endReasonLabel(selected.endReason, tx)}</span>}
                <span style={{ flex: 1 }} />
                {(selected.status === "running" || selected.status === "waiting") && canStop && (
                  <button type="button" className="btn sm danger" disabled={stopMut.loading} onClick={() => stop(selected.id)}>
                    {tx("Stop this run", "إيقاف هذا التشغيل")}
                  </button>
                )}
              </div>
              {selected.error && <div style={{ color: "var(--bad)", marginBottom: 12 }}>{selected.error}</div>}
              <div style={{ fontWeight: 600, marginBottom: 8 }}>{tx("Trigger payload", "بيانات المُشغّل")}</div>
              <pre style={{ background: "var(--bg-1)", padding: 12, borderRadius: 8, fontSize: 12, whiteSpace: "pre-wrap" }}>{JSON.stringify(selected.context.trigger, null, 2)}</pre>
              {selected.context.vars && Object.keys(selected.context.vars).length > 0 && (
                <>
                  <div style={{ fontWeight: 600, margin: "16px 0 8px" }}>{tx("Variables", "المتغيرات")}</div>
                  <pre style={{ background: "var(--bg-1)", padding: 12, borderRadius: 8, fontSize: 12, whiteSpace: "pre-wrap" }}>{JSON.stringify(selected.context.vars, null, 2)}</pre>
                </>
              )}
              <div style={{ fontWeight: 600, margin: "16px 0 8px" }}>{tx("Steps", "الخطوات")}</div>
              {(order.length ? order : Object.keys(selected.stepsSnapshot.steps)).map((stepId, i) => {
                const step = selected.stepsSnapshot.steps[stepId];
                if (!step) return null;
                const reached = stepId in (selected.result ?? {});
                return (
                  <div key={stepId} style={{ marginBottom: 12, opacity: reached ? 1 : 0.55 }}>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>
                      {i + 1}. {tx(...stepLabel(step.type))}{" "}
                      <span className="mono muted" style={{ fontWeight: 400 }}>
                        ({stepId})
                      </span>
                      {!reached && <span className="muted"> · {tx("not reached", "لم يُنفَّذ")}</span>}
                    </div>
                    {reached && (
                      <pre style={{ background: "var(--bg-1)", padding: 8, borderRadius: 6, fontSize: 11, whiteSpace: "pre-wrap" }}>{JSON.stringify(selected.result[stepId] ?? null, null, 2)}</pre>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
