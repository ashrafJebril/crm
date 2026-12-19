import { useCallback, useEffect, useMemo, useState } from "react";
import { useTweaks } from "@/tweaks/context";
import { makeTx } from "@/lib/tx";
import { useFetch, useMutation } from "@/api/useFetch";
import { usePermissions } from "@/auth/usePermissions";
import { api } from "@/api/client";
import { Modal } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import { IconAlert, IconChev, IconPlay } from "@/icons";
import type {
  BranchConfig,
  Workflow,
  WorkflowExportDoc,
  WorkflowRun,
  WorkflowRunsPage,
  WorkflowSettings,
  WorkflowStats,
  WorkflowStep,
  WorkflowStepGraph,
  WorkflowStepType,
} from "./types";
import { MAX_STEPS } from "./types";
import {
  branchLaneImpact,
  duplicateStep,
  insertStep,
  orderedStepIds,
  pruneUnreachable,
  removalImpact,
  removeStep,
  setBranchConfig,
  setFailureBranch,
  stepCount,
  type InsertPoint,
} from "./graph";
import { STEP_META, allVariables, countIssues, validateStep, validateTrigger, variablesFor } from "./stepMeta";
import { WorkflowSettingsModal } from "./WorkflowSettingsModal";
import { newBranchId } from "./config/ParityStepForms";
import { useLifecycleStages, useManualWorkflows, useTeamMembers } from "./config/dataSources";
import { FlowCanvas, TRIGGER_NODE_ID } from "./FlowCanvas";
import { StepInspector } from "./StepInspector";
import { useStageOptions } from "./config/StepConfigForms";
import { ExecutionsTab } from "./ExecutionsTab";
import type { WorkflowDraft } from "./templates";
import { TestWorkflowModal } from "./TestWorkflowModal";
import { LockedWorkflow } from "./LockedWorkflow";
import { isSystemWorkflow } from "./systemWorkflow";
import { isSystemLocked, lifecycleErrorText } from "@/screens/settings/lifecycle/lifecycleErrors";
import "./workflows.css";

const EMPTY_GRAPH: WorkflowStepGraph = { entry: null, steps: {} };
const ZOOM_STEPS = [0.6, 0.75, 0.9, 1, 1.1, 1.25];

export const newStepId = () => `step_${Math.random().toString(36).slice(2, 10)}`;

function defaultConfigFor(type: WorkflowStepType): WorkflowStep["config"] {
  switch (type) {
    case "condition":
      return { field: "", operator: "equals", value: "" };
    case "ai_condition":
      return { prompt: "" };
    case "send_whatsapp":
      return { message: "" };
    case "send_whatsapp_template":
      return { name: "", language: "", variables: [] };
    case "ask_agent":
      return { prompt: "" };
    case "update_data":
      return { operation: "add_tag", tag: "" };
    case "delay":
      return { amount: 1, unit: "hours" };
    case "notify_staff":
      return { recipient: "assignee", messageKey: "" };
    case "branch":
      return { branches: [{ id: newBranchId(), label: "Branch 1", match: "all", conditions: [] }] };
    case "assign":
      return { target: "ai" };
    case "open_conversation":
      return {};
    case "close_conversation":
      return {};
    case "add_comment":
      return { text: "" };
    case "jump_to":
      return { stepId: "", maxJumps: 3 };
    case "trigger_workflow":
      return { workflowId: "" };
    case "date_time":
      return { timezone: "Asia/Amman", mode: "business_hours", hours: {} };
    case "http_request":
      return { method: "GET", url: "" };
    case "update_lifecycle":
      return { key: "" };
    case "send_capi_event":
      return { eventName: "Purchase", value: "", currency: "JOD" };
    case "create_order":
      return { value: "", currency: "JOD" };
    case "ask_question":
      return { text: "", type: "text", timeoutMinutes: 1440 };
  }
}

/** Saves a JSON document as a file download. */
function downloadJson(doc: unknown, filename: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

const safeFileName = (name: string) => (name.trim() || "workflow").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 80);

type Draft = WorkflowDraft;

const snapshot = (d: Draft) => JSON.stringify(d);
const BLANK: Draft = { name: "", description: "", settings: {}, triggerType: "contact_created", triggerConfig: {}, graph: EMPTY_GRAPH };

export function WorkflowBuilder({
  workflowId,
  template,
  onClose,
  onOpen,
}: {
  workflowId: string | null;
  /** Opens another workflow (after Duplicate). */
  onOpen?: (id: string) => void;
  /** Unsaved starting point when installing a template. */
  template?: { draft: WorkflowDraft; needsStage: boolean; setupNote?: string | null; focusStepId?: string | null };
  onClose: () => void;
}) {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const { toast } = useToast();

  const wfQ = useFetch<Workflow>(workflowId ? `/workflows/${workflowId}` : null);

  const [id, setId] = useState<string | null>(workflowId);
  // A template starts as an unsaved draft, so "Unsaved changes" shows until the first save.
  const [draft, setDraft] = useState<Draft>(template?.draft ? { description: "", settings: {}, ...template.draft } : BLANK);
  const [saved, setSaved] = useState<string>(snapshot(BLANK));
  const [status, setStatus] = useState<Workflow["status"]>("draft");
  const [webhookSecret, setWebhookSecret] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(
    template?.focusStepId ?? (workflowId ? null : TRIGGER_NODE_ID),
  );
  const [setupNote, setSetupNote] = useState<string | null>(template?.setupNote ?? null);
  const [error, setError] = useState<string | null>(
    template?.needsStage
      ? tx(
          "Pick the stage that should start this workflow. Your pipeline has no Won stage to preselect.",
          "اختر المرحلة التي تبدأ هذه الأتمتة. لا توجد مرحلة «تم الفوز» في مسارك لاختيارها تلقائيًا.",
        )
      : null,
  );
  const [tab, setTab] = useState<"builder" | "runs">("builder");
  const [showTest, setShowTest] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; dropped: number } | null>(null);
  const [pendingBranch, setPendingBranch] = useState<{ id: string; config: BranchConfig; dropped: number } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [version, setVersion] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [busy, setBusy] = useState(false);
  const { can } = usePermissions();
  const canEditWf = can("workflows.update");
  const canSaveWf = id ? canEditWf : can("workflows.create");
  const noPermTip = canEditWf ? undefined : tx("You don't have permission to do this", "ليست لديك صلاحية للقيام بذلك");

  useEffect(() => {
    if (!wfQ.data) return;
    const loaded: Draft = {
      name: wfQ.data.name,
      description: wfQ.data.description ?? "",
      settings: wfQ.data.settings ?? {},
      triggerType: wfQ.data.triggerType,
      triggerConfig: wfQ.data.triggerConfig ?? {},
      graph: wfQ.data.steps ?? EMPTY_GRAPH,
    };
    setId(wfQ.data.id);
    setDraft(loaded);
    setSaved(snapshot(loaded));
    setStatus(wfQ.data.status);
    setWebhookSecret(wfQ.data.webhookSecret);
    setVersion(wfQ.data.version ?? null);
  }, [wfQ.data]);

  // The paged form returns {items,total}; an older server returns a plain array.
  const runsQ = useFetch<WorkflowRunsPage | WorkflowRun[]>(id ? `/workflows/${id}/runs?paged=1&limit=1` : null);
  const runCount = Array.isArray(runsQ.data) ? runsQ.data.length : (runsQ.data?.total ?? 0);
  const runCountCapped = Array.isArray(runsQ.data) && runCount >= 50;
  const statsQ = useFetch<WorkflowStats>(id ? `/workflows/${id}/stats` : null);
  const counts = statsQ.data?.steps ?? null;

  const lifecycleStages = useLifecycleStages();
  const teamMembers = useTeamMembers();
  const manualWorkflows = useManualWorkflows(id);

  const stageOptions = useStageOptions();
  const { name, triggerType, triggerConfig, graph } = draft;
  const settings: WorkflowSettings = draft.settings ?? {};
  const total = useMemo(() => stepCount(graph), [graph]);
  const canAdd = total < MAX_STEPS;
  const dirty = snapshot(draft) !== saved;

  // Warn before a full page unload drops unsaved edits.
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty]);

  const order = useMemo(() => orderedStepIds(graph), [graph]);

  // A deal-won template installed without a Won stage would fire on every stage change.
  const stageIssue =
    template?.needsStage && triggerType === "ticket_stage_changed" && !triggerConfig.stageId
      ? tx("Pick the stage that starts this workflow", "اختر المرحلة التي تبدأ هذه الأتمتة")
      : null;

  const issues = useMemo(() => {
    const map: Record<string, string | null> = {
      [TRIGGER_NODE_ID]: validateTrigger(triggerType, triggerConfig, tx) ?? stageIssue,
    };
    for (const sid of order) map[sid] = validateStep(graph.steps[sid], tx, graph);
    return map;
    // tx only changes with the language.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, order, triggerType, triggerConfig, stageIssue, t.lang]);
  const issueCount = countIssues(graph, triggerType, triggerConfig, tx) + (stageIssue ? 1 : 0);

  const labelByPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const v of allVariables(triggerType, graph, tx, triggerConfig)) map.set(v.path, v.label);
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [triggerType, triggerConfig, graph, t.lang]);
  const triggerVariables = useMemo(
    () => variablesFor(triggerType, EMPTY_GRAPH, null, tx, triggerConfig),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [triggerType, triggerConfig, t.lang],
  );
  const stageLabel = useCallback((sid: string) => stageOptions.find((s) => s.id === sid)?.label, [stageOptions]);
  const summaryCtx = useMemo(
    () => ({
      tx,
      variableLabel: (p: string) => labelByPath.get(p) ?? p,
      stageLabel,
      userLabel: (uid: string) => teamMembers.find((m) => m.id === uid)?.name,
      workflowLabel: (wid: string) => manualWorkflows.find((w) => w.id === wid)?.name,
      stepLabel: (sid: string) => {
        const i = order.indexOf(sid);
        const s = graph.steps[sid];
        return s ? `${i + 1}. ${tx(STEP_META[s.type].en, STEP_META[s.type].ar)}` : undefined;
      },
      lifecycleLabel: (key: string) => lifecycleStages.find((s) => s.key === key)?.name,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [labelByPath, stageLabel, teamMembers, manualWorkflows, lifecycleStages, order, graph, t.lang],
  );

  const setGraph = (fn: (g: WorkflowStepGraph) => WorkflowStepGraph) => setDraft((d) => ({ ...d, graph: fn(d.graph) }));

  type SavePayload = Omit<Draft, "graph"> & { steps: WorkflowStepGraph };
  const createMut = useMutation<SavePayload, Workflow>((input) => api.post("/workflows", input));
  const updateMut = useMutation<SavePayload & { id: string }, Workflow>(({ id: wid, ...input }) => api.patch(`/workflows/${wid}`, input));
  const activateMut = useMutation<string, Workflow>((wid) => api.post(`/workflows/${wid}/activate`));
  const deactivateMut = useMutation<string, Workflow>((wid) => api.post(`/workflows/${wid}/deactivate`));
  const stopMut = useMutation<string, Workflow>((wid) => api.post(`/workflows/${wid}/stop`));
  const duplicateMut = useMutation<string, Workflow>((wid) => api.post(`/workflows/${wid}/duplicate`));

  /** A failed save/activate/pause: the system-workflow 409 gets its copy; other messages as before. */
  const actionError = (e: unknown) => (isSystemLocked(e) ? lifecycleErrorText(e, tx) : (e as Error).message);

  /** Saves the draft; returns the workflow id, or null when saving failed. */
  async function save(opts: { quiet?: boolean } = {}): Promise<string | null> {
    setError(null);
    // The server rejects a delay without a positive wait even on a draft save.
    const badDelay = order.find((sid) => {
      const s = graph.steps[sid];
      return s.type === "delay" && !(Number.isFinite(s.config.amount) && s.config.amount > 0);
    });
    if (badDelay) {
      setSelectedId(badDelay);
      setTab("builder");
      setError(tx("Set a wait time above 0 on the Delay step before saving.", "حدّد مدة انتظار أكبر من 0 في خطوة التأخير قبل الحفظ."));
      return null;
    }
    const finalName = name.trim() || tx("Untitled workflow", "أتمتة بلا عنوان");
    const next: Draft = { ...draft, name: finalName, graph: pruneUnreachable(graph) };
    const payload: SavePayload = {
      name: next.name,
      description: next.description ?? "",
      settings: next.settings ?? {},
      triggerType: next.triggerType,
      triggerConfig: next.triggerConfig,
      steps: next.graph,
    };
    setBusy(true);
    try {
      const res = id ? await updateMut.mutate({ ...payload, id }) : await createMut.mutate(payload);
      setId(res.id);
      setStatus(res.status);
      setWebhookSecret(res.webhookSecret);
      if (res.version != null) setVersion(res.version);
      setDraft(next);
      setSaved(snapshot(next));
      if (!opts.quiet) toast(tx("Workflow saved", "تم حفظ الأتمتة"), "success");
      return res.id;
    } catch (e) {
      setError(actionError(e));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function onActivate() {
    const wid = dirty || !id ? await save({ quiet: true }) : id;
    if (!wid) return;
    setBusy(true);
    try {
      const res = await activateMut.mutate(wid);
      setStatus(res.status);
      if (res.version != null) setVersion(res.version);
      toast(tx("Workflow published", "تم نشر الأتمتة"), "success");
    } catch (e) {
      setError(actionError(e));
    } finally {
      setBusy(false);
    }
  }

  async function onDeactivate() {
    if (!id) return;
    setBusy(true);
    try {
      setStatus((await deactivateMut.mutate(id)).status);
      toast(tx("Workflow paused", "تم إيقاف الأتمتة"), "info");
    } catch (e) {
      setError(actionError(e));
    } finally {
      setBusy(false);
    }
  }

  async function onStop() {
    if (!id) return;
    setBusy(true);
    try {
      setStatus((await stopMut.mutate(id)).status);
      toast(tx("Workflow stopped. Runs in progress were ended.", "أُوقفت الأتمتة وأُنهيت التشغيلات الجارية."), "info");
      runsQ.refetch();
    } catch (e) {
      setError(actionError(e));
    } finally {
      setBusy(false);
    }
  }

  async function onDuplicateWorkflow() {
    const wid = dirty || !id ? await save({ quiet: true }) : id;
    if (!wid) return;
    setBusy(true);
    try {
      const copy = await duplicateMut.mutate(wid);
      toast(tx("Workflow duplicated", "تم نسخ الأتمتة"), "success");
      onOpen?.(copy.id);
    } catch (e) {
      setError(actionError(e));
    } finally {
      setBusy(false);
    }
  }

  async function onExport() {
    if (!id) return;
    if (dirty) toast(tx("Exporting the last saved version", "يتم تصدير آخر نسخة محفوظة"), "info");
    try {
      const doc = await api.get<WorkflowExportDoc>(`/workflows/${id}/export`);
      downloadJson(doc, `${safeFileName(doc.name ?? name)}.json`);
    } catch (e) {
      setError(actionError(e));
    }
  }

  async function onTest() {
    const wid = dirty || !id ? await save({ quiet: true }) : id;
    if (wid) setShowTest(true);
  }

  function onInsert(at: InsertPoint, type: WorkflowStepType) {
    if (!canAdd) {
      toast(tx(`A workflow can have at most ${MAX_STEPS} steps`, `يمكن أن تحتوي الأتمتة على ${MAX_STEPS} خطوة كحد أقصى`), "error");
      return;
    }
    const step = { id: newStepId(), type, config: defaultConfigFor(type) } as WorkflowStep;
    setGraph((g) => insertStep(g, at, step));
    setSelectedId(step.id);
  }

  function requestDelete(sid: string) {
    const dropped = removalImpact(graph, sid).length;
    if (dropped > 0) setPendingDelete({ id: sid, dropped });
    else doDelete(sid);
  }

  function doDelete(sid: string) {
    setGraph((g) => removeStep(g, sid).graph);
    setSelectedId(null);
    setPendingDelete(null);
  }

  function onBranchConfig(sid: string, config: BranchConfig) {
    const step = graph.steps[sid];
    if (step?.type !== "branch") return;
    const kept = new Set(config.branches.map((b) => b.id));
    const dropped = new Set<string>();
    for (const b of step.config.branches) if (!kept.has(b.id)) branchLaneImpact(graph, sid, b.id).forEach((x) => dropped.add(x));
    if (dropped.size > 0) setPendingBranch({ id: sid, config, dropped: dropped.size });
    else setGraph((g) => setBranchConfig(g, sid, config));
  }

  function onFailureBranch(sid: string, on: boolean) {
    setGraph((g) => setFailureBranch(g, sid, on));
  }

  function onDuplicate(sid: string) {
    if (!canAdd) return;
    const copyId = newStepId();
    setGraph((g) => duplicateStep(g, sid, copyId));
    setSelectedId(copyId);
  }

  function back() {
    if (dirty) setConfirmLeave(true);
    else onClose();
  }

  function jumpToFirstIssue() {
    setTab("builder");
    if (issues[TRIGGER_NODE_ID]) return setSelectedId(TRIGGER_NODE_ID);
    const first = order.find((sid) => issues[sid]);
    if (first) setSelectedId(first);
  }

  const pendingStep = pendingDelete ? graph.steps[pendingDelete.id] : undefined;
  const pendingIsCondition = pendingStep?.type === "condition" || pendingStep?.type === "ai_condition";

  const activateBlocked = issueCount > 0 || !graph.entry;
  const activateTitle = !graph.entry
    ? tx("Add at least one step first", "أضف خطوة واحدة على الأقل أولاً")
    : issueCount > 0
      ? tx("Fix the highlighted steps first", "أصلح الخطوات المميزة أولاً")
      : undefined;

  if (workflowId && wfQ.loading && !wfQ.data) {
    return <div className="wf-builder muted" style={{ padding: 32 }}>{tx("Loading…", "جارٍ التحميل…")}</div>;
  }

  // SP-24: a system workflow is managed in Automatic messages (read-only here).
  if (wfQ.data && isSystemWorkflow(wfQ.data)) {
    return <LockedWorkflow wf={wfQ.data} tx={tx} lang={t.lang} onClose={onClose} />;
  }

  return (
    <div className="wf-builder">
      <div className="wf-head">
        <button type="button" className="btn icon ghost" onClick={back} aria-label={tx("Back to workflows", "العودة إلى الأتمتة")}>
          {/* Chevron points forward; rotate for "back", then mirror for RTL. */}
          <span className="flip-rtl" style={{ display: "inline-flex" }}>
            <span style={{ display: "inline-flex", transform: "rotate(180deg)" }}>
              <IconChev w={16} />
            </span>
          </span>
        </button>
        <div className="wf-name">
          <input
            value={name}
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
            placeholder={tx("Name this workflow", "سمِّ هذه الأتمتة")}
            aria-label={tx("Workflow name", "اسم الأتمتة")}
          />
          <span className={`badge ${status === "active" ? "ok" : status === "stopped" ? "bad" : ""}`.trim()}>
            {status === "active" ? tx("Active", "نشطة") : status === "stopped" ? tx("Stopped", "متوقفة") : tx("Draft", "مسودة")}
          </span>
          {version != null && version > 0 && (
            <span className="muted mono" style={{ fontSize: 11 }} title={tx("Published version", "النسخة المنشورة")}>
              v{version}
            </span>
          )}
          <span
            className={`wf-step-count mono ${canAdd ? "" : "full"}`.trim()}
            title={tx(`A workflow can have at most ${MAX_STEPS} steps`, `يمكن أن تحتوي الأتمتة على ${MAX_STEPS} خطوة كحد أقصى`)}
          >
            {total} / {MAX_STEPS}
          </span>
          {dirty && <span className="wf-unsaved">{tx("Unsaved changes", "تغييرات غير محفوظة")}</span>}
        </div>
        <div className="wf-tabs" role="tablist" aria-label={tx("View", "العرض")}>
          <button type="button" role="tab" className="wf-tab" aria-selected={tab === "builder"} onClick={() => setTab("builder")}>
            {tx("Builder", "الإنشاء")}
          </button>
          <button
            type="button"
            role="tab"
            className="wf-tab"
            aria-selected={tab === "runs"}
            disabled={!id}
            title={id ? undefined : tx("Save the workflow to see its runs", "احفظ الأتمتة لرؤية تشغيلاتها")}
            onClick={() => setTab("runs")}
          >
            {tx("Runs", "التشغيلات")}
            {id && runCount > 0 && <span className="mono"> · {runCountCapped ? "50+" : runCount}</span>}
          </button>
        </div>
        <div className="wf-head-actions">
          {issueCount > 0 && (
            <button type="button" className="wf-issues" onClick={jumpToFirstIssue}>
              <IconAlert w={12} />
              {issueCount === 1
                ? tx("1 step needs attention", "خطوة واحدة تحتاج إلى انتباه")
                : tx(`${issueCount} steps need attention`, `${issueCount} خطوات تحتاج إلى انتباه`)}
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => setShowSettings(true)}
            aria-label={tx("Workflow settings", "إعدادات الأتمتة")}
            title={tx("Workflow settings", "إعدادات الأتمتة")}
          >
            ⚙ {tx("Settings", "الإعدادات")}
          </button>
          {id && (
            <button type="button" className="btn" onClick={onDuplicateWorkflow} disabled={busy || !can("workflows.create")}>
              {tx("Duplicate", "نسخ")}
            </button>
          )}
          {id && (
            <button type="button" className="btn" onClick={onExport} disabled={busy}>
              {tx("Export", "تصدير")}
            </button>
          )}
          <button type="button" className="btn" onClick={onTest} disabled={busy || !graph.entry || !canEditWf} title={noPermTip}>
            <IconPlay w={12} />
            {tx("Test", "اختبار")}
          </button>
          <button type="button" className="btn" onClick={() => save()} disabled={busy || !canSaveWf} title={canSaveWf ? undefined : tx("You don't have permission to do this", "ليست لديك صلاحية للقيام بذلك")}>
            {tx("Save", "حفظ")}
          </button>
          {status === "active" ? (
            <>
              <button
                type="button"
                className="btn"
                onClick={onDeactivate}
                disabled={busy || !canEditWf}
                title={canEditWf ? tx("Back to draft. Runs in progress keep going.", "العودة إلى مسودة. تستمر التشغيلات الجارية.") : noPermTip}
              >
                {tx("Unpublish", "إلغاء النشر")}
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={onStop}
                disabled={busy || !canEditWf}
                title={canEditWf ? tx("Stop the workflow and end every run in progress", "إيقاف الأتمتة وإنهاء كل التشغيلات الجارية") : noPermTip}
              >
                {tx("Stop", "إيقاف")}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn primary"
              onClick={onActivate}
              disabled={busy || activateBlocked || !canEditWf}
              title={canEditWf ? activateTitle : noPermTip}
            >
              {tx("Publish", "نشر")}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="wf-error" role="alert">
          <IconAlert w={14} />
          <span style={{ flex: 1 }}>{error}</span>
          <button type="button" className="btn icon ghost sm" onClick={() => setError(null)} aria-label={tx("Dismiss", "إغلاق")}>
            ✕
          </button>
        </div>
      )}

      {setupNote && (
        <div className="wf-note" role="note">
          <IconAlert w={14} />
          <span style={{ flex: 1 }}>{setupNote}</span>
          <button type="button" className="btn icon ghost sm" onClick={() => setSetupNote(null)} aria-label={tx("Dismiss", "إغلاق")}>
            ✕
          </button>
        </div>
      )}

      {tab === "builder" || !id ? (
        <div className="wf-body">
          <div
            className="wf-canvas"
            onKeyDown={(e) => {
              if (e.key === "Escape" && !(e.target as HTMLElement).closest(".wf-picker")) setSelectedId(null);
            }}
          >
            <div className="wf-zoom">
              <div className="wf-tabs" aria-label={tx("Zoom", "التكبير")}>
                <button
                  type="button"
                  className="wf-tab"
                  aria-label={tx("Zoom out", "تصغير")}
                  disabled={zoom <= ZOOM_STEPS[0]}
                  onClick={() => setZoom((z) => ZOOM_STEPS[Math.max(0, ZOOM_STEPS.indexOf(z) - 1)])}
                >
                  −
                </button>
                <button type="button" className="wf-tab mono" aria-label={tx("Reset zoom", "إعادة التكبير")} onClick={() => setZoom(1)}>
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  className="wf-tab"
                  aria-label={tx("Zoom in", "تكبير")}
                  disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
                  onClick={() => setZoom((z) => ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, ZOOM_STEPS.indexOf(z) + 1)])}
                >
                  +
                </button>
              </div>
            </div>
            <FlowCanvas
              graph={graph}
              triggerType={triggerType}
              triggerConfig={triggerConfig}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onInsert={onInsert}
              issues={issues}
              ctx={summaryCtx}
              zoom={zoom}
              tx={tx}
              canAdd={canAdd}
              counts={counts}
            />
          </div>
          <StepInspector
            selectedId={selectedId}
            graph={graph}
            order={order}
            issues={issues}
            triggerType={triggerType}
            triggerConfig={triggerConfig}
            onTriggerType={(tt) => setDraft((d) => ({ ...d, triggerType: tt, triggerConfig: {} }))}
            onTriggerConfig={(c) => setDraft((d) => ({ ...d, triggerConfig: c }))}
            onStepConfig={(sid, config) =>
              setGraph((g) => ({ ...g, steps: { ...g.steps, [sid]: { ...g.steps[sid], config } as WorkflowStep } }))
            }
            onBranchConfig={onBranchConfig}
            onFailureBranch={onFailureBranch}
            onDelete={requestDelete}
            onDuplicate={onDuplicate}
            onClose={() => setSelectedId(null)}
            variablesFor={(sid) => variablesFor(triggerType, graph, sid, tx, triggerConfig)}
            triggerVariables={triggerVariables}
            stageOptions={stageOptions}
            workflowId={id}
            webhookSecret={webhookSecret}
            tx={tx}
          />
        </div>
      ) : (
        <ExecutionsTab
          workflowId={id}
          tx={tx}
          lang={t.lang}
          canStop={canEditWf}
          onChanged={() => {
            runsQ.refetch();
            statsQ.refetch();
          }}
        />
      )}

      {showTest && id && (
        <TestWorkflowModal
          workflowId={id}
          triggerType={triggerType}
          onClose={() => {
            setShowTest(false);
            runsQ.refetch();
            statsQ.refetch();
          }}
          tx={tx}
        />
      )}

      {showSettings && (
        <WorkflowSettingsModal
          settings={settings}
          description={draft.description ?? ""}
          manualTrigger={triggerType === "manual"}
          variables={triggerVariables}
          onSave={(nextSettings, description) => {
            setDraft((d) => ({ ...d, settings: nextSettings, description }));
            setShowSettings(false);
          }}
          onClose={() => setShowSettings(false)}
          tx={tx}
        />
      )}

      {pendingBranch && (
        <Modal onClose={() => setPendingBranch(null)} label={tx("Remove branch", "حذف الفرع")}>
          <h3 style={{ marginTop: 0 }}>{tx("Remove this branch?", "حذف هذا الفرع؟")}</h3>
          <p className="muted" style={{ fontSize: 13 }}>
            {pendingBranch.dropped === 1
              ? tx("The 1 step on its lane will be deleted.", "ستُحذف الخطوة الموجودة في مساره.")
              : tx(`The ${pendingBranch.dropped} steps on its lane will be deleted.`, `ستُحذف ${pendingBranch.dropped} خطوات من مساره.`)}
          </p>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
            <button type="button" className="btn" onClick={() => setPendingBranch(null)}>
              {tx("Cancel", "إلغاء")}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                const { id: sid, config } = pendingBranch;
                setGraph((g) => setBranchConfig(g, sid, config));
                setPendingBranch(null);
              }}
            >
              {tx("Remove", "حذف")}
            </button>
          </div>
        </Modal>
      )}

      {confirmLeave && (
        <Modal onClose={() => setConfirmLeave(false)} label={tx("Unsaved changes", "تغييرات غير محفوظة")}>
          <h3 style={{ marginTop: 0 }}>{tx("Leave without saving?", "المغادرة دون حفظ؟")}</h3>
          <p className="muted" style={{ fontSize: 13 }}>
            {tx("Your changes to this workflow will be lost.", "ستفقد تغييراتك على هذه الأتمتة.")}
          </p>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
            <button type="button" className="btn ghost" onClick={onClose}>
              {tx("Discard changes", "تجاهل التغييرات")}
            </button>
            <button type="button" className="btn" onClick={() => setConfirmLeave(false)}>
              {tx("Keep editing", "متابعة التحرير")}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={async () => {
                if (await save()) onClose();
                else setConfirmLeave(false);
              }}
            >
              {tx("Save and leave", "حفظ ومغادرة")}
            </button>
          </div>
        </Modal>
      )}

      {pendingDelete && (
        <Modal onClose={() => setPendingDelete(null)} label={tx("Delete step", "حذف الخطوة")}>
          <h3 style={{ marginTop: 0 }}>
            {pendingIsCondition ? tx("Delete this condition?", "حذف هذا الشرط؟") : tx("Delete this step?", "حذف هذه الخطوة؟")}
          </h3>
          <p className="muted" style={{ fontSize: 13 }}>
            {!pendingIsCondition
              ? pendingDelete.dropped === 1
                ? tx(
                    "Steps on its main lane move up to take its place. The 1 step on its other lanes will be deleted.",
                    "ستنتقل خطوات مساره الرئيسي لتأخذ مكانه. وستُحذف الخطوة الموجودة في مساراته الأخرى.",
                  )
                : tx(
                    `Steps on its main lane move up to take its place. The ${pendingDelete.dropped} steps on its other lanes will be deleted.`,
                    `ستنتقل خطوات مساره الرئيسي لتأخذ مكانه. وستُحذف ${pendingDelete.dropped} خطوات من مساراته الأخرى.`,
                  )
              : pendingDelete.dropped === 1
              ? tx(
                  "Steps on the Yes lane move up to take its place. The 1 step on the No lane will be deleted.",
                  "ستنتقل خطوات مسار نعم لتأخذ مكانه. وستُحذف الخطوة الموجودة في مسار لا.",
                )
              : tx(
                  `Steps on the Yes lane move up to take its place. The ${pendingDelete.dropped} steps on the No lane will be deleted.`,
                  `ستنتقل خطوات مسار نعم لتأخذ مكانه. وستُحذف ${pendingDelete.dropped} خطوات من مسار لا.`,
                )}
          </p>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
            <button type="button" className="btn" onClick={() => setPendingDelete(null)}>
              {tx("Cancel", "إلغاء")}
            </button>
            <button type="button" className="btn primary" onClick={() => doDelete(pendingDelete.id)}>
              {tx("Delete", "حذف")}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
