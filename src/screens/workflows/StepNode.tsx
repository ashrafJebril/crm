import type { ReactNode } from "react";
import type { Tx } from "@/lib/tx";
import type { StepCount, WorkflowStepType } from "./types";
import {
  IconAlert,
  IconArrow,
  IconBolt,
  IconCal,
  IconCheckCircle,
  IconClock,
  IconComment,
  IconFlow,
  IconGlobe,
  IconLayers,
  IconRoute,
  IconSend,
  IconSparkles,
  IconTag,
  IconTemplate,
  IconUsers,
  IconX,
  IconChart,
  IconBell,
  IconInbox,
  IconStar,
} from "@/icons";
import { GROUP_LABEL, STEP_META, splitTemplate, type StepGroup } from "./stepMeta";
import { stepGroup } from "./systemWorkflow";

const TYPE_ICON: Record<WorkflowStepType, (p: { w?: number }) => ReactNode> = {
  send_whatsapp: IconSend,
  send_whatsapp_template: IconTemplate,
  ask_question: IconComment,
  ask_agent: IconSparkles,
  condition: IconRoute,
  ai_condition: IconRoute,
  branch: IconLayers,
  delay: IconClock,
  date_time: IconCal,
  jump_to: IconArrow,
  trigger_workflow: IconFlow,
  update_data: IconTag,
  update_lifecycle: IconStar,
  create_order: IconChart,
  notify_staff: IconBell,
  assign: IconUsers,
  open_conversation: IconInbox,
  close_conversation: IconCheckCircle,
  add_comment: IconComment,
  http_request: IconGlobe,
  send_capi_event: IconChart,
};

export function StepIcon({ type, size }: { type: WorkflowStepType | "trigger"; size?: "lg" }) {
  // Unknown types get a neutral tone and icon.
  const tone: StepGroup | "trigger" = type === "trigger" ? "trigger" : stepGroup(type);
  const Icon = type === "trigger" ? IconBolt : (TYPE_ICON[type] ?? IconSend);
  return (
    <span className={`wf-ico wf-tone-${tone}${size ? ` ${size}` : ""}`} aria-hidden="true">
      <Icon w={size === "lg" ? 18 : 16} />
    </span>
  );
}

/** Renders a template, turning {{variable}} tokens into chips. */
export function TemplateText({ text, variableLabel }: { text: string; variableLabel: (path: string) => string }) {
  return (
    <>
      {splitTemplate(text).map((part, i) =>
        part.kind === "text" ? (
          <span key={i}>{part.text}</span>
        ) : (
          <span key={i} className="wf-var">
            {variableLabel(part.path)}
          </span>
        ),
      )}
    </>
  );
}

export function stepKindLabel(type: WorkflowStepType, tx: Tx): string {
  const meta = STEP_META[type];
  const group = GROUP_LABEL[meta?.group ?? "message"];
  const isBranch = type === "condition" || type === "ai_condition" || type === "branch";
  return isBranch ? `${tx(group[0], group[1])} · ${tx("Branch", "تفرّع")}` : tx(group[0], group[1]);
}

/** Per-step run counts from /workflows/:id/stats. */
export function StepCounts({ counts, tx }: { counts: StepCount; tx: Tx }) {
  return (
    <span className="wf-counts" title={tx("Runs that reached / passed / failed this step", "التشغيلات التي وصلت / نجحت / فشلت في هذه الخطوة")}>
      <span>→ {counts.entered}</span>
      <span className="ok">✓ {counts.succeeded}</span>
      {counts.failed > 0 && (
        <span className="bad">
          <IconX w={10} /> {counts.failed}
        </span>
      )}
    </span>
  );
}

export function StepNode({
  type,
  kind,
  title,
  summary,
  issue,
  selected,
  onSelect,
  variableLabel,
  counts,
  tx,
}: {
  type: WorkflowStepType | "trigger";
  kind: string;
  title: string;
  summary: string;
  issue: string | null;
  selected: boolean;
  onSelect: () => void;
  variableLabel: (path: string) => string;
  counts?: StepCount | null;
  tx?: Tx;
}) {
  return (
    <button
      type="button"
      className={`wf-node${type === "trigger" ? " is-trigger" : ""}${issue ? " is-invalid" : ""}`}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <StepIcon type={type} />
      <span style={{ minWidth: 0 }}>
        <span className="wf-kind">{kind}</span>
        <span className="wf-title">{title}</span>
        <span className="wf-sum" dir="auto">
          <TemplateText text={summary} variableLabel={variableLabel} />
        </span>
        {issue && (
          <span className="wf-warn">
            <IconAlert w={12} />
            {issue}
          </span>
        )}
        {counts && tx && <StepCounts counts={counts} tx={tx} />}
      </span>
    </button>
  );
}
