import type { Tx } from "@/lib/tx";
import { OPTIONAL_FAILURE_LANE, type BranchConfig, type WorkflowStep, type WorkflowStepGraph, type WorkflowTriggerType } from "./types";
import { IconAlert, IconX } from "@/icons";
import { isForkStep } from "./graph";
import { STEP_META, TRIGGER_META, TRIGGER_ORDER, type WorkflowVariable } from "./stepMeta";
import { StepIcon, stepKindLabel } from "./StepNode";
import { TRIGGER_NODE_ID } from "./FlowCanvas";
import { AiConditionConfigForm, ConditionConfigForm, DelayConfigForm, UpdateDataConfigForm } from "./config/StepConfigForms";
import { AskAgentConfigForm, SendWhatsappConfigForm, SendWhatsappTemplateConfigForm } from "./config/MessageConfigForms";
import {
  AddCommentConfigForm,
  AskQuestionConfigForm,
  AssignConfigForm,
  BranchConfigForm,
  CloseConversationConfigForm,
  CreateOrderConfigForm,
  DateTimeConfigForm,
  HttpRequestConfigForm,
  JumpToConfigForm,
  OpenConversationConfigForm,
  SendCapiEventConfigForm,
  TriggerWorkflowConfigForm,
  UpdateLifecycleConfigForm,
} from "./config/ParityStepForms";
import { TriggerConfigFields } from "./config/TriggerConfigFields";
import { triggerMeta } from "./systemWorkflow";

interface Props {
  selectedId: string | null;
  graph: WorkflowStepGraph;
  order: string[];
  issues: Record<string, string | null>;
  triggerType: WorkflowTriggerType;
  triggerConfig: Record<string, unknown>;
  onTriggerType: (t: WorkflowTriggerType) => void;
  onTriggerConfig: (c: Record<string, unknown>) => void;
  onStepConfig: (id: string, config: WorkflowStep["config"]) => void;
  /** Branch config changes go through the graph (removed branches drop their lanes). */
  onBranchConfig: (id: string, config: BranchConfig) => void;
  /** Turn a step's optional failure lane on/off. */
  onFailureBranch: (id: string, on: boolean) => void;
  onDelete: (id: string) => void;
  onDuplicate: (id: string) => void;
  onClose: () => void;
  variablesFor: (stepId: string) => WorkflowVariable[];
  triggerVariables: WorkflowVariable[];
  stageOptions: Array<{ id: string; label: string }>;
  workflowId: string | null;
  webhookSecret: string | null;
  tx: Tx;
}

function Issue({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return (
    <div className="wf-callout warn" role="alert">
      <IconAlert w={14} />
      <span>{text}</span>
    </div>
  );
}

export function StepInspector(p: Props) {
  const { tx, selectedId } = p;

  if (selectedId === TRIGGER_NODE_ID) {
    const meta = TRIGGER_META[p.triggerType] ?? triggerMeta(p.triggerType);
    return (
      <aside className="wf-inspector" aria-label={tx("Trigger settings", "إعدادات المُشغّل")}>
        <div className="wf-ins-head">
          <StepIcon type="trigger" size="lg" />
          <div>
            <h3>
              {tx("Trigger", "المُشغّل")} · {tx(meta.en, meta.ar)}
            </h3>
            <p>{tx("What starts this workflow", "ما يبدأ هذه الأتمتة")}</p>
          </div>
          <button type="button" className="btn icon ghost sm" aria-label={tx("Close panel", "إغلاق اللوحة")} onClick={p.onClose}>
            <IconX w={14} />
          </button>
        </div>
        <div className="wf-ins-body">
          <Issue text={p.issues[TRIGGER_NODE_ID]} />
          <div className="wf-field">
            <label className="wf-label" htmlFor="wf-trg-type">
              {tx("When this happens", "عندما يحدث هذا")}
            </label>
            <select id="wf-trg-type" className="wf-input" value={p.triggerType} onChange={(e) => p.onTriggerType(e.target.value as WorkflowTriggerType)}>
              {TRIGGER_ORDER.map((t) => (
                <option key={t} value={t}>
                  {tx(TRIGGER_META[t].en, TRIGGER_META[t].ar)}
                </option>
              ))}
            </select>
            <p className="wf-hint">{tx(meta.descEn, meta.descAr)}</p>
          </div>
          <TriggerConfigFields
            triggerType={p.triggerType}
            triggerConfig={p.triggerConfig}
            onChange={p.onTriggerConfig}
            workflowId={p.workflowId}
            webhookSecret={p.webhookSecret}
            stageOptions={p.stageOptions}
            variables={p.triggerVariables}
            tx={tx}
          />
        </div>
        <div className="wf-ins-foot">
          <span className="wf-hint">{tx("The trigger can be changed but not deleted.", "يمكن تغيير المُشغّل لكن لا يمكن حذفه.")}</span>
        </div>
      </aside>
    );
  }

  const step = selectedId ? p.graph.steps[selectedId] : undefined;
  if (!step) {
    return (
      <aside className="wf-inspector" aria-label={tx("Step settings", "إعدادات الخطوة")}>
        <div className="wf-ins-empty">
          <StepIcon type="trigger" size="lg" />
          <h3>{tx("Select a step", "اختر خطوة")}</h3>
          <p className="wf-hint">{tx("Click a card to edit it, or a + to add a step.", "انقر على بطاقة لتعديلها، أو على + لإضافة خطوة.")}</p>
        </div>
      </aside>
    );
  }

  const meta = STEP_META[step.type] ?? { en: step.type, ar: step.type };
  const index = p.order.indexOf(step.id) + 1;
  const variables = p.variablesFor(step.id);
  const set = (config: WorkflowStep["config"]) => p.onStepConfig(step.id, config);
  const canFail = OPTIONAL_FAILURE_LANE.includes(step.type);

  return (
    <aside className="wf-inspector" aria-label={tx("Step settings", "إعدادات الخطوة")}>
      <div className="wf-ins-head">
        <StepIcon type={step.type} size="lg" />
        <div>
          <h3>{tx(meta.en, meta.ar)}</h3>
          <p>
            {stepKindLabel(step.type, tx)} · {tx(`step ${index} of ${p.order.length}`, `الخطوة ${index} من ${p.order.length}`)}
          </p>
        </div>
        <button type="button" className="btn icon ghost sm" aria-label={tx("Close panel", "إغلاق اللوحة")} onClick={p.onClose}>
          <IconX w={14} />
        </button>
      </div>
      {/* Keyed by step so per-form local state never leaks between steps. */}
      <div className="wf-ins-body" key={step.id}>
        <Issue text={p.issues[step.id]} />
        {step.type === "condition" && <ConditionConfigForm config={step.config} onChange={set} variables={variables} tx={tx} />}
        {step.type === "ai_condition" && <AiConditionConfigForm config={step.config} onChange={set} tx={tx} />}
        {step.type === "delay" && <DelayConfigForm config={step.config} onChange={set} tx={tx} />}
        {step.type === "update_data" && <UpdateDataConfigForm config={step.config} onChange={set} stageOptions={p.stageOptions} tx={tx} />}
        {step.type === "send_whatsapp" && <SendWhatsappConfigForm config={step.config} onChange={set} triggerType={p.triggerType} variables={variables} tx={tx} />}
        {step.type === "send_whatsapp_template" && <SendWhatsappTemplateConfigForm config={step.config} onChange={set} variables={variables} tx={tx} />}
        {step.type === "ask_agent" && <AskAgentConfigForm config={step.config} onChange={set} variables={variables} stepId={step.id} tx={tx} />}
        {step.type === "branch" && <BranchConfigForm config={step.config} onChange={(c) => p.onBranchConfig(step.id, c)} variables={variables} tx={tx} />}
        {step.type === "assign" && <AssignConfigForm config={step.config} onChange={set} tx={tx} />}
        {step.type === "open_conversation" && <OpenConversationConfigForm tx={tx} />}
        {step.type === "close_conversation" && <CloseConversationConfigForm config={step.config} onChange={set} tx={tx} />}
        {step.type === "add_comment" && <AddCommentConfigForm config={step.config} onChange={set} variables={variables} tx={tx} />}
        {step.type === "jump_to" && <JumpToConfigForm config={step.config} onChange={set} graph={p.graph} selfId={step.id} tx={tx} />}
        {step.type === "trigger_workflow" && <TriggerWorkflowConfigForm config={step.config} onChange={set} workflowId={p.workflowId} tx={tx} />}
        {step.type === "date_time" && <DateTimeConfigForm config={step.config} onChange={set} tx={tx} />}
        {step.type === "http_request" && <HttpRequestConfigForm config={step.config} onChange={set} tx={tx} />}
        {step.type === "update_lifecycle" && <UpdateLifecycleConfigForm config={step.config} onChange={set} tx={tx} />}
        {step.type === "send_capi_event" && <SendCapiEventConfigForm config={step.config} onChange={set} tx={tx} />}
        {step.type === "create_order" && <CreateOrderConfigForm config={step.config} onChange={set} tx={tx} />}
        {step.type === "ask_question" && <AskQuestionConfigForm config={step.config} onChange={set} variables={variables} tx={tx} />}
        {step.type === "notify_staff" && <p className="wf-hint">{tx("Managed in Automatic messages.", "تُدار من الرسائل التلقائية.")}</p>}
        {canFail && (
          <label className="wf-check">
            <input type="checkbox" checked={step.failureBranch === true} onChange={(e) => p.onFailureBranch(step.id, e.target.checked)} />
            <span>
              {tx("Add a failure branch", "إضافة مسار للفشل")}
              <span className="wf-hint" style={{ display: "block" }}>
                {tx(
                  "If this step fails, continue down Failure instead of stopping the run. An empty Failure lane ends the run.",
                  "إذا فشلت هذه الخطوة، يكمل التشغيل في مسار الفشل بدل أن يتوقف. مسار الفشل الفارغ ينهي التشغيل.",
                )}
              </span>
            </span>
          </label>
        )}
      </div>
      <div className="wf-ins-foot">
        <button type="button" className="btn sm ghost danger" onClick={() => p.onDelete(step.id)}>
          {tx("Delete step", "حذف الخطوة")}
        </button>
        {!isForkStep(step) && (
          <button type="button" className="btn sm" onClick={() => p.onDuplicate(step.id)}>
            {tx("Duplicate", "تكرار")}
          </button>
        )}
      </div>
    </aside>
  );
}
