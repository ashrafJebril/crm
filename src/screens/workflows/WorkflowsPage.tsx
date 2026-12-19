// src/screens/workflows/WorkflowsPage.tsx
import { memo, useEffect, useRef, useState } from "react";
import { useTweaks } from "@/tweaks/context";
import { makeTx, type Tx } from "@/lib/tx";
import { useFetch } from "@/api/useFetch";
import { usePermissions } from "@/auth/usePermissions";
import { PageHeader } from "@/components/PageHeader";
import { useToast } from "@/components/Toast";
import { api } from "@/api/client";
import { IconPlus } from "@/icons";
import type { Pipeline } from "@/lib/types";
import type { Workflow, WorkflowExportDoc, WorkflowStatus, WorkflowStepGraph, WorkflowStepType } from "./types";
import { WorkflowBuilder, newStepId } from "./WorkflowBuilder";
import { orderedStepIds } from "./graph";
import { StepIcon } from "./StepNode";
import { instantiateTemplate, WORKFLOW_TEMPLATES, type WorkflowDraft, type WorkflowTemplate } from "./templates";
import { AUTOMATIC_MESSAGES_HREF, MANAGED_BADGE, isSystemWorkflow, newWorkflowTrigger, stepLabel, triggerMeta, withoutNewParams } from "./systemWorkflow";
import "./workflows.css";

const MAX_CHAIN_ICONS = 7;
/** Same cap the server applies to an imported document. */
const MAX_IMPORT_BYTES = 400 * 1024;

type StatusFilter = "all" | WorkflowStatus;

type Open =
  | { kind: "existing"; id: string }
  | { kind: "blank" }
  | { kind: "template"; template: { draft: WorkflowDraft; needsStage: boolean; setupNote?: string | null; focusStepId?: string | null } };

/** Trigger icon followed by one icon per step, in reading order. */
function StepChain({ graph, tx }: { graph: WorkflowStepGraph; tx: Tx }) {
  const order = orderedStepIds(graph);
  if (order.length === 0) return <span className="wf-hint">{tx("No steps yet", "لا توجد خطوات بعد")}</span>;
  return (
    <div className="wf-card-chain" aria-label={tx(`${order.length} steps`, `${order.length} خطوات`)}>
      {order.slice(0, MAX_CHAIN_ICONS).map((sid) => {
        const type: WorkflowStepType = graph.steps[sid].type;
        return (
          <span key={sid} title={tx(...stepLabel(type))}>
            <StepIcon type={type} />
          </span>
        );
      })}
      {order.length > MAX_CHAIN_ICONS && <span className="mono muted" style={{ fontSize: 11 }}>+{order.length - MAX_CHAIN_ICONS}</span>}
    </div>
  );
}

function TriggerLine({ type, tx }: { type: Workflow["triggerType"]; tx: Tx }) {
  const trigger = triggerMeta(type);
  return (
    <div className="wf-card-trigger">
      <StepIcon type="trigger" />
      <span>
        {tx("When", "عندما")}: <b style={{ color: "var(--ink-1)", fontWeight: 600 }}>{tx(trigger.en, trigger.ar)}</b>
      </span>
    </div>
  );
}

function WorkflowCard({ wf, onOpen, lang }: { wf: Workflow; onOpen: () => void; lang: "en" | "ar" }) {
  const tx = makeTx(lang);
  const graph = wf.steps ?? { entry: null, steps: {} };
  const count = orderedStepIds(graph).length;
  const system = isSystemWorkflow(wf);
  return (
    <button type="button" className="wf-card" onClick={onOpen}>
      <div className="wf-card-top">
        <h3>{wf.name || tx("Untitled workflow", "أتمتة بلا عنوان")}</h3>
        <span className={`badge ${wf.status === "active" ? "ok" : wf.status === "stopped" ? "bad" : ""}`.trim()}>
          {wf.status === "active"
            ? tx("Active", "نشطة")
            : wf.status === "stopped"
              ? tx("Stopped", "متوقفة")
              : system
                ? tx("Off", "متوقفة")
                : tx("Draft", "مسودة")}
        </span>
      </div>
      {system && <span className="badge accent" style={{ justifySelf: "start" }}>{tx(MANAGED_BADGE[0], MANAGED_BADGE[1])}</span>}
      <TriggerLine type={wf.triggerType} tx={tx} />
      {system ? (
        <span className="wf-hint">
          {tx("Change it in", "عدّلها من")}{" "}
          <span
            role="link"
            tabIndex={0}
            style={{ color: "var(--accent)", textDecoration: "underline" }}
            onClick={(e) => {
              e.stopPropagation();
              window.location.hash = AUTOMATIC_MESSAGES_HREF;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.stopPropagation();
                e.preventDefault();
                window.location.hash = AUTOMATIC_MESSAGES_HREF;
              }
            }}
          >
            {tx("Automatic messages", "الرسائل التلقائية")}
          </span>
        </span>
      ) : (
        <StepChain graph={graph} tx={tx} />
      )}
      <div className="wf-card-foot">
        <span>{count === 1 ? tx("1 step", "خطوة واحدة") : tx(`${count} steps`, `${count} خطوات`)}</span>
        <span>
          {tx("Updated", "آخر تحديث")} {new Date(wf.updatedAt).toLocaleDateString(lang === "ar" ? "ar" : "en", { dateStyle: "medium" })}
        </span>
      </div>
    </button>
  );
}

function TemplateCard({ tpl, onUse, tx }: { tpl: WorkflowTemplate; onUse: () => void; tx: Tx }) {
  const graph = typeof tpl.steps === "function" ? tpl.steps(tx) : tpl.steps;
  return (
    <button type="button" className="wf-card wf-template" onClick={onUse}>
      <div className="wf-card-top">
        <h3>{tx(tpl.name[0], tpl.name[1])}</h3>
        <span className="badge accent">{tx("Template", "قالب")}</span>
      </div>
      <p className="wf-template-desc">{tx(tpl.description[0], tpl.description[1])}</p>
      <TriggerLine type={tpl.triggerType} tx={tx} />
      <StepChain graph={graph} tx={tx} />
      <div className="wf-card-foot">
        <span>{tx("Opens as a draft you can edit", "يُفتح كمسودة قابلة للتعديل")}</span>
        <span className="wf-template-use">{tx("Use template →", "استخدم القالب ←")}</span>
      </div>
    </button>
  );
}

function WorkflowsPageImpl() {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const { can } = usePermissions();
  const { data, loading, refetch } = useFetch<Workflow[]>("/workflows");
  const pipelinesQ = useFetch<Pipeline[]>("/pipelines");
  const workflows = data ?? [];
  const [open, setOpen] = useState<Open | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  async function importFile(file: File) {
    if (file.size > MAX_IMPORT_BYTES) {
      toast(tx("The file is too large (400 KB at most)", "الملف كبير جدًا (400 كيلوبايت كحد أقصى)"), "error");
      return;
    }
    let doc: WorkflowExportDoc;
    try {
      doc = JSON.parse(await file.text()) as WorkflowExportDoc;
    } catch {
      toast(tx("This file isn't valid JSON", "هذا الملف ليس JSON صالحًا"), "error");
      return;
    }
    if (!doc || typeof doc !== "object" || doc.format !== "tkana.workflow") {
      toast(tx("This file isn't an exported workflow", "هذا الملف ليس أتمتة مُصدَّرة"), "error");
      return;
    }
    setImporting(true);
    try {
      const created = await api.post<Workflow>("/workflows/import", doc);
      toast(tx("Workflow imported as a draft", "تم استيراد الأتمتة كمسودة"), "success");
      refetch();
      setOpen({ kind: "existing", id: created.id });
    } catch (e) {
      toast((e as Error).message || tx("Import failed", "فشل الاستيراد"), "error", e);
    } finally {
      setImporting(false);
    }
  }

  // "Custom automations" (Settings → Automatic messages): `?new=1&trigger=<type>`
  // opens a new user workflow with that trigger, once.
  useEffect(() => {
    const read = () => {
      const trigger = newWorkflowTrigger(window.location.hash);
      if (!trigger) return;
      window.history.replaceState(null, "", withoutNewParams(window.location.hash));
      if (!can("workflows.create")) return;
      setOpen({
        kind: "template",
        template: { draft: { name: "", triggerType: trigger, triggerConfig: {}, graph: { entry: null, steps: {} } }, needsStage: false },
      });
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [can]);

  if (open !== null) {
    return (
      <WorkflowBuilder
        workflowId={open.kind === "existing" ? open.id : null}
        template={open.kind === "template" ? open.template : undefined}
        onClose={() => {
          setOpen(null);
          refetch();
        }}
        onOpen={(wid) => {
          refetch();
          setOpen({ kind: "existing", id: wid });
        }}
      />
    );
  }

  const installTemplate = (tpl: WorkflowTemplate) => {
    const wonStageId = (pipelinesQ.data ?? []).flatMap((p) => p.stages).find((s) => s.isWon)?.id ?? null;
    setOpen({ kind: "template", template: instantiateTemplate(tpl, { tx, newId: newStepId, wonStageId }) });
  };

  const hasWorkflows = workflows.length > 0;
  const shown = statusFilter === "all" ? workflows : workflows.filter((w) => w.status === statusFilter);
  const filters: Array<[StatusFilter, string]> = [
    ["all", tx("All", "الكل")],
    ["active", tx("Active", "نشطة")],
    ["draft", tx("Draft", "مسودة")],
    ["stopped", tx("Stopped", "متوقفة")],
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <PageHeader
        title={tx("Workflows", "الأتمتة")}
        subtitle={tx(
          "Automate what happens when a contact, message, or ticket event occurs.",
          "أتمتة ما يحدث عند وقوع حدث متعلق بجهة اتصال أو رسالة أو تذكرة.",
        )}
        actions={
          <div style={{ display: "flex", gap: 8 }}>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void importFile(file);
              }}
            />
            <button
              type="button"
              className="btn"
              disabled={!can("workflows.create") || importing}
              title={
                can("workflows.create")
                  ? tx("Import a workflow exported as JSON", "استيراد أتمتة مُصدَّرة بصيغة JSON")
                  : tx("You don't have permission to do this", "ليست لديك صلاحية للقيام بذلك")
              }
              onClick={() => fileRef.current?.click()}
            >
              {importing ? tx("Importing…", "جارٍ الاستيراد…") : tx("Import", "استيراد")}
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={!can("workflows.create")}
              title={can("workflows.create") ? undefined : tx("You don't have permission to do this", "ليست لديك صلاحية للقيام بذلك")}
              onClick={() => setOpen({ kind: "blank" })}
            >
              <IconPlus w={14} />
              {tx("New workflow", "أتمتة جديدة")}
            </button>
          </div>
        }
      />

      <div style={{ flex: 1, overflowY: "auto", padding: "0 32px 32px", display: "grid", gap: 28, alignContent: "start" }}>
        {loading && !hasWorkflows ? (
          <div className="muted">{tx("Loading…", "جارٍ التحميل…")}</div>
        ) : (
          hasWorkflows && (
            <section>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                <h2 className="wf-section-title">{tx("Your workflows", "أتمتتك")}</h2>
                <div className="wf-tabs" role="tablist" aria-label={tx("Filter by status", "تصفية حسب الحالة")}>
                  {filters.map(([key, label]) => (
                    <button key={key} type="button" role="tab" className="wf-tab" aria-selected={statusFilter === key} onClick={() => setStatusFilter(key)}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {shown.length === 0 ? (
                <p className="wf-hint">{tx("No workflows with this status.", "لا توجد أتمتة بهذه الحالة.")}</p>
              ) : (
                <div className="wf-list">
                  {shown.map((wf) => (
                    <WorkflowCard key={wf.id} wf={wf} lang={t.lang} onOpen={() => setOpen({ kind: "existing", id: wf.id })} />
                  ))}
                </div>
              )}
            </section>
          )
        )}

        <section>
          <h2 className="wf-section-title">
            {hasWorkflows ? tx("Templates", "القوالب") : tx("Start with a template or build your own", "ابدأ بقالب أو أنشئ أتمتتك")}
          </h2>
          <p className="wf-section-sub">
            {tx(
              "Templates open as drafts. Review the messages, save, then publish.",
              "تُفتح القوالب كمسودات. راجع الرسائل واحفظ ثم انشر.",
            )}
          </p>
          <div className="wf-list">
            <button type="button" className="wf-card wf-blank" onClick={() => setOpen({ kind: "blank" })}>
              <span className="wf-ico lg wf-tone-trigger" aria-hidden="true">
                <IconPlus w={18} />
              </span>
              <h3>{tx("Blank workflow", "أتمتة فارغة")}</h3>
              <p className="wf-template-desc">
                {tx("Pick a trigger and add your own steps.", "اختر مُشغّلاً وأضف خطواتك بنفسك.")}
              </p>
            </button>
            {WORKFLOW_TEMPLATES.map((tpl) => (
              <TemplateCard key={tpl.id} tpl={tpl} tx={tx} onUse={() => installTemplate(tpl)} />
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

const WorkflowsPage = memo(WorkflowsPageImpl);
export default WorkflowsPage;
