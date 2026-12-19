import { useState, type ReactNode } from "react";
import type { Tx } from "@/lib/tx";
import type { StepCount, WorkflowStep, WorkflowStepGraph, WorkflowStepType, WorkflowTriggerType } from "./types";
import { IconArrow, IconPlus } from "@/icons";
import { lanesOf, readLane, type InsertPoint, type Lane } from "./graph";
import { STEP_META, TRIGGER_META, summarizeStep, summarizeTrigger, type SummaryCtx } from "./stepMeta";
import { StepNode, stepKindLabel } from "./StepNode";
import { StepPicker } from "./StepPicker";
import { triggerMeta } from "./systemWorkflow";

export const TRIGGER_NODE_ID = "__trigger__";

const slotKey = (at: InsertPoint) =>
  at.kind === "entry"
    ? "entry"
    : at.kind === "after"
      ? `after:${at.stepId}`
      : at.kind === "branch"
        ? `${at.branch}:${at.conditionId}`
        : `lane:${at.stepId}:${at.lane}`;

/** Lane label + tone for display. */
export function laneLabel(step: WorkflowStep, lane: Lane, tx: Tx): { text: string; tone: "yes" | "no" | "fail" | "timeout" | "branch" | "ok" } {
  if (lane === "then") return { text: tx("Yes", "نعم"), tone: "yes" };
  if (lane === "else") return { text: step.type === "branch" ? tx("Else", "غير ذلك") : tx("No", "لا"), tone: "no" };
  if (lane === "failure") return { text: step.type === "date_time" ? tx("Outside", "خارج الوقت") : tx("Failure", "فشل"), tone: "fail" };
  if (lane === "timeout") return { text: tx("No reply", "بلا رد"), tone: "timeout" };
  if (lane === "next") return { text: step.type === "date_time" ? tx("Inside", "ضمن الوقت") : tx("Success", "نجاح"), tone: "ok" };
  const id = lane.slice("branch:".length);
  const branches = step.type === "branch" ? step.config.branches : [];
  const i = branches.findIndex((b) => b.id === id);
  return { text: branches[i]?.label || tx(`Branch ${i + 1}`, `المسار ${i + 1}`), tone: "branch" };
}

interface Props {
  graph: WorkflowStepGraph;
  triggerType: WorkflowTriggerType;
  triggerConfig: Record<string, unknown>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onInsert: (at: InsertPoint, type: WorkflowStepType) => void;
  issues: Record<string, string | null>;
  ctx: SummaryCtx;
  zoom: number;
  tx: Tx;
  /** False at the 100-step limit: add slots are disabled. */
  canAdd?: boolean;
  /** Per-step run counts (Runs badge). */
  counts?: Record<string, StepCount> | null;
}

export function FlowCanvas({ graph, triggerType, triggerConfig, selectedId, onSelect, onInsert, issues, ctx, zoom, tx, canAdd = true, counts }: Props) {
  const [openSlot, setOpenSlot] = useState<string | null>(null);

  function pick(at: InsertPoint, type: WorkflowStepType) {
    setOpenSlot(null);
    onInsert(at, type);
  }

  function slot(at: InsertPoint, variant: "plus" | "end", label?: string): ReactNode {
    const key = slotKey(at);
    const open = openSlot === key && canAdd;
    const toggle = () => canAdd && setOpenSlot(open ? null : key);
    const limitTip = canAdd ? undefined : tx("This workflow has reached 100 steps", "وصلت هذه الأتمتة إلى 100 خطوة");
    return (
      <div className="wf-slot" key={`slot-${key}`}>
        <div className="wf-edge" />
        <div className="wf-slot-anchor">
          {variant === "plus" ? (
            <button
              type="button"
              className="wf-plus"
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label={tx("Add a step here", "أضف خطوة هنا")}
              title={limitTip ?? tx("Add a step here", "أضف خطوة هنا")}
              disabled={!canAdd}
              onClick={toggle}
            >
              <IconPlus w={12} stroke={2} />
            </button>
          ) : (
            <button type="button" className="wf-end-add" aria-haspopup="menu" aria-expanded={open} disabled={!canAdd} title={limitTip} onClick={toggle}>
              <IconPlus w={12} stroke={2} />
              {label ?? tx("Add step", "إضافة خطوة")}
            </button>
          )}
          {open && <StepPicker onPick={(type) => pick(at, type)} onClose={() => setOpenSlot(null)} tx={tx} />}
        </div>
        <div className="wf-edge" style={variant === "end" ? { height: 14 } : undefined} />
        {variant === "end" && <span className="wf-end-cap">{tx("End", "النهاية")}</span>}
      </div>
    );
  }

  function insertPointFor(step: WorkflowStep, lane: Lane): InsertPoint {
    if (lane === "next") return { kind: "after", stepId: step.id };
    if ((lane === "then" || lane === "else") && (step.type === "condition" || step.type === "ai_condition")) {
      return { kind: "branch", conditionId: step.id, branch: lane };
    }
    return { kind: "lane", stepId: step.id, lane };
  }

  /** Renders a chain from `startId` until it ends or forks. */
  function chain(startId: string | undefined, visited: Set<string>): ReactNode[] {
    const nodes: ReactNode[] = [];
    let id = startId;
    while (id && !visited.has(id) && graph.steps[id]) {
      visited.add(id);
      const step = graph.steps[id];
      const meta = STEP_META[step.type] ?? { en: step.type, ar: step.type };
      nodes.push(
        <StepNode
          key={step.id}
          type={step.type}
          kind={stepKindLabel(step.type, tx)}
          title={tx(meta.en, meta.ar)}
          summary={summarizeStep(step, ctx)}
          issue={issues[step.id] ?? null}
          selected={selectedId === step.id}
          onSelect={() => onSelect(step.id)}
          variableLabel={ctx.variableLabel}
          counts={counts?.[step.id] ?? null}
          tx={tx}
        />,
      );

      if (step.type === "jump_to" && step.config.stepId) {
        const target = step.config.stepId;
        const targetStep = graph.steps[target];
        nodes.push(
          <button
            type="button"
            key={`${step.id}-jump`}
            className="wf-jump-chip"
            onClick={() => targetStep && onSelect(target)}
            disabled={!targetStep}
            title={tx("Select the target step", "تحديد خطوة الوجهة")}
          >
            <IconArrow w={11} />
            {targetStep
              ? tx(`Jumps to “${ctx.stepLabel?.(target) ?? target}”`, `ينتقل إلى «${ctx.stepLabel?.(target) ?? target}»`)
              : tx("Jump target missing", "خطوة الانتقال غير موجودة")}
          </button>,
        );
      }

      const lanes = lanesOf(step);
      if (lanes.length > 1) {
        nodes.push(
          <div className="wf-edge" key={`${step.id}-stem`} style={{ height: 18 }} />,
          <div className="wf-lanes" key={`${step.id}-lanes`}>
            {lanes.map((lane) => {
              const start = readLane(step, lane);
              const at = insertPointFor(step, lane);
              const label = laneLabel(step, lane, tx);
              return (
                <div className="wf-lane" key={lane}>
                  <span className={`wf-lane-label ${label.tone}`}>{label.text}</span>
                  {start ? [slot(at, "plus"), ...chain(start, visited)] : slot(at, "end")}
                </div>
              );
            })}
          </div>,
        );
        return nodes;
      }

      nodes.push(slot({ kind: "after", stepId: step.id }, step.next ? "plus" : "end"));
      id = step.next;
    }
    return nodes;
  }

  const trigger = TRIGGER_META[triggerType] ?? triggerMeta(triggerType);

  return (
    <div className="wf-flow" style={{ zoom }}>
      <StepNode
        type="trigger"
        kind={tx("When", "عندما")}
        title={tx(trigger.en, trigger.ar)}
        summary={summarizeTrigger(triggerType, triggerConfig, ctx)}
        issue={issues[TRIGGER_NODE_ID] ?? null}
        selected={selectedId === TRIGGER_NODE_ID}
        onSelect={() => onSelect(TRIGGER_NODE_ID)}
        variableLabel={ctx.variableLabel}
      />
      {graph.entry
        ? [slot({ kind: "entry" }, "plus"), ...chain(graph.entry, new Set())]
        : slot({ kind: "entry" }, "end", tx("Add the first step", "أضف الخطوة الأولى"))}
    </div>
  );
}
