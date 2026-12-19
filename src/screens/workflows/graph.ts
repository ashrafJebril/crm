// Pure edits on the workflow step graph. The backend runner walks `entry` →
// lanes (`next`, `thenNext`/`elseNext`, `branchNext[id]`, `onFailure`,
// `onTimeout`). A fork step (condition, AI condition, branch) ends its chain
// in lanes that never rejoin, and an action step with a failure/timeout lane
// forks the same way — every helper here keeps that tree shape. A jump_to's
// target (`config.stepId`) is a link, not an edge.
import { hasFailureLane, type BranchConfig, type WorkflowStep, type WorkflowStepGraph } from "./types";

type ConditionLike = Extract<WorkflowStep, { type: "condition" | "ai_condition" }>;
type BranchStep = Extract<WorkflowStep, { type: "branch" }>;

/** A lane is one outgoing edge of a step. */
export type Lane = "next" | "then" | "else" | "failure" | "timeout" | `branch:${string}`;

export type InsertPoint =
  | { kind: "entry" }
  | { kind: "after"; stepId: string }
  | { kind: "branch"; conditionId: string; branch: "then" | "else" }
  | { kind: "lane"; stepId: string; lane: Lane };

/** Where a step is linked from: the graph entry, or a lane on another step. */
type IncomingRef = { kind: "entry" } | { kind: "lane"; from: string; lane: Lane };

/** Yes/No condition steps (the legacy two-lane fork). */
export const isBranchStep = (step: WorkflowStep): step is ConditionLike =>
  step.type === "condition" || step.type === "ai_condition";

/** Steps without a `next`: they end their chain by forking into lanes. */
export const isForkStep = (step: WorkflowStep): step is ConditionLike | BranchStep =>
  isBranchStep(step) || step.type === "branch";

/** The lanes a step has, in display order (left → right in LTR). */
export function lanesOf(step: WorkflowStep): Lane[] {
  if (isBranchStep(step)) return ["then", "else"];
  if (step.type === "branch") return [...(step.config.branches ?? []).map((b) => `branch:${b.id}` as Lane), "else"];
  const lanes: Lane[] = ["next"];
  if (hasFailureLane(step)) lanes.push("failure");
  if (step.type === "ask_question") lanes.push("timeout");
  return lanes;
}

/** Whether a step renders as a split (more than one lane). */
export const forksAt = (step: WorkflowStep): boolean => lanesOf(step).length > 1;

export function readLane(step: WorkflowStep, lane: Lane): string | undefined {
  if (lane === "then") return isBranchStep(step) ? step.thenNext : undefined;
  if (lane === "else") return isForkStep(step) ? step.elseNext : undefined;
  if (lane === "next") return isForkStep(step) ? undefined : step.next;
  if (lane === "failure") return isForkStep(step) ? undefined : step.onFailure;
  if (lane === "timeout") return step.type === "ask_question" ? step.onTimeout : undefined;
  if (step.type !== "branch") return undefined;
  return step.branchNext?.[lane.slice("branch:".length)];
}

function laneExists(step: WorkflowStep, lane: Lane): boolean {
  return lanesOf(step).includes(lane);
}

function writeLane(step: WorkflowStep, lane: Lane, target: string | undefined): WorkflowStep {
  if (lane.startsWith("branch:")) {
    const b = step as BranchStep;
    const branchNext = { ...(b.branchNext ?? {}) };
    const id = lane.slice("branch:".length);
    if (target) branchNext[id] = target;
    else delete branchNext[id];
    return { ...b, branchNext } as WorkflowStep;
  }
  const key = { next: "next", then: "thenNext", else: "elseNext", failure: "onFailure", timeout: "onTimeout" }[lane as Exclude<Lane, `branch:${string}`>];
  return { ...step, [key]: target } as WorkflowStep;
}

function readRef(graph: WorkflowStepGraph, ref: IncomingRef): string | undefined {
  if (ref.kind === "entry") return graph.entry ?? undefined;
  const from = graph.steps[ref.from];
  return from ? readLane(from, ref.lane) : undefined;
}

/** Returns a copy of the graph with the pointer `ref` set to `target`. */
function writeRef(graph: WorkflowStepGraph, ref: IncomingRef, target: string | undefined): WorkflowStepGraph {
  if (ref.kind === "entry") return { ...graph, entry: target ?? null };
  const from = graph.steps[ref.from];
  return { ...graph, steps: { ...graph.steps, [ref.from]: writeLane(from, ref.lane, target) } };
}

function incomingRef(graph: WorkflowStepGraph, id: string): IncomingRef | null {
  if (graph.entry === id) return { kind: "entry" };
  for (const step of Object.values(graph.steps)) {
    for (const lane of lanesOf(step)) {
      if (readLane(step, lane) === id) return { kind: "lane", from: step.id, lane };
    }
  }
  return null;
}

function refForInsertPoint(graph: WorkflowStepGraph, at: InsertPoint): IncomingRef | null {
  if (at.kind === "entry") return { kind: "entry" };
  if (at.kind === "after") {
    const parent = graph.steps[at.stepId];
    return parent && !isForkStep(parent) ? { kind: "lane", from: at.stepId, lane: "next" } : null;
  }
  if (at.kind === "branch") {
    const cond = graph.steps[at.conditionId];
    return cond && isBranchStep(cond) ? { kind: "lane", from: at.conditionId, lane: at.branch } : null;
  }
  const step = graph.steps[at.stepId];
  return step && laneExists(step, at.lane) ? { kind: "lane", from: at.stepId, lane: at.lane } : null;
}

/** Ids a step points at, in lane order. */
function childrenOf(step: WorkflowStep): string[] {
  return lanesOf(step)
    .map((l) => readLane(step, l))
    .filter((id): id is string => Boolean(id));
}

/** Ids reachable from `start`, depth-first, lanes in display order. */
function collect(graph: WorkflowStepGraph, start: string | undefined | null, seen = new Set<string>()): string[] {
  const out: string[] = [];
  const stack = start ? [start] : [];
  while (stack.length) {
    const id = stack.pop()!;
    const step = graph.steps[id];
    if (!step || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    stack.push(...childrenOf(step).reverse());
  }
  return out;
}

/** The lane a newly inserted step hands the rest of the chain to. */
function primaryLane(step: WorkflowStep): Lane {
  if (isBranchStep(step)) return "then";
  if (step.type === "branch") {
    const first = step.config.branches?.[0];
    return first ? (`branch:${first.id}` as Lane) : "else";
  }
  return "next";
}

/**
 * Links `step` in at `at`, moving whatever was there to come after it. A new
 * fork inherits the rest of the chain on its first lane, so nothing is lost.
 */
export function insertStep(graph: WorkflowStepGraph, at: InsertPoint, step: WorkflowStep): WorkflowStepGraph {
  const ref = refForInsertPoint(graph, at);
  if (!ref) return graph;
  const successor = readRef(graph, ref);
  const linked = writeLane(step, primaryLane(step), successor);
  const withStep = { ...graph, steps: { ...graph.steps, [linked.id]: linked } };
  return writeRef(withStep, ref, linked.id);
}

/** The lane that takes a removed step's place: `next`, or a fork's first non-empty lane. */
function continuationLane(step: WorkflowStep): Lane | null {
  if (!isForkStep(step)) return "next";
  return lanesOf(step).find((l) => readLane(step, l)) ?? null;
}

/** Steps that removing `id` would also delete (its other lanes), excluding `id`. */
export function removalImpact(graph: WorkflowStepGraph, id: string): string[] {
  const step = graph.steps[id];
  if (!step) return [];
  const keep = continuationLane(step);
  const out: string[] = [];
  for (const lane of lanesOf(step)) {
    if (lane === keep) continue;
    out.push(...collect(graph, readLane(step, lane)));
  }
  return out;
}

/**
 * Removes a step and reconnects its parent to whatever came after it. A fork
 * is replaced by its first non-empty lane; failure/timeout lanes (and the
 * fork's other lanes) are deleted.
 */
export function removeStep(graph: WorkflowStepGraph, id: string): { graph: WorkflowStepGraph; removed: string[] } {
  const step = graph.steps[id];
  if (!step) return { graph, removed: [] };

  const dropped = removalImpact(graph, id);
  const lane = continuationLane(step);
  const continuation = lane ? readLane(step, lane) : undefined;
  const ref = incomingRef(graph, id);
  const relinked = ref ? writeRef(graph, ref, continuation) : graph;

  const steps = { ...relinked.steps };
  for (const gone of [id, ...dropped]) delete steps[gone];
  return { graph: { ...relinked, steps }, removed: [id, ...dropped] };
}

/** Deletes everything on one lane of a step (and clears the lane). */
export function dropLane(graph: WorkflowStepGraph, stepId: string, lane: Lane): WorkflowStepGraph {
  const step = graph.steps[stepId];
  if (!step) return graph;
  const gone = collect(graph, readLane(step, lane));
  const steps = { ...graph.steps, [stepId]: writeLane(step, lane, undefined) };
  for (const g of gone) delete steps[g];
  return { ...graph, steps };
}

/** Turns a step's opt-in failure lane on or off (off deletes the lane's steps). */
export function setFailureBranch(graph: WorkflowStepGraph, stepId: string, on: boolean): WorkflowStepGraph {
  const step = graph.steps[stepId];
  if (!step) return graph;
  const base = on ? graph : dropLane(graph, stepId, "failure");
  const s = base.steps[stepId];
  return { ...base, steps: { ...base.steps, [stepId]: { ...s, failureBranch: on || undefined, onFailure: on ? s.onFailure : undefined } as WorkflowStep } };
}

/** Steps that would be deleted with a branch's lane. */
export function branchLaneImpact(graph: WorkflowStepGraph, stepId: string, branchId: string): string[] {
  const step = graph.steps[stepId];
  return step ? collect(graph, readLane(step, `branch:${branchId}`)) : [];
}

/** Writes a branch step's config; lanes of removed branches are deleted. */
export function setBranchConfig(graph: WorkflowStepGraph, stepId: string, config: BranchConfig): WorkflowStepGraph {
  const step = graph.steps[stepId];
  if (!step || step.type !== "branch") return graph;
  const keep = new Set(config.branches.map((b) => b.id));
  let g = graph;
  for (const b of step.config.branches ?? []) if (!keep.has(b.id)) g = dropLane(g, stepId, `branch:${b.id}`);
  const s = g.steps[stepId] as BranchStep;
  const branchNext = Object.fromEntries(Object.entries(s.branchNext ?? {}).filter(([k]) => keep.has(k)));
  return { ...g, steps: { ...g.steps, [stepId]: { ...s, config, branchNext } } };
}

/** Inserts a copy of a non-fork step directly after it (failure/timeout lanes are not copied). */
export function duplicateStep(graph: WorkflowStepGraph, id: string, newId: string): WorkflowStepGraph {
  const step = graph.steps[id];
  if (!step || isForkStep(step)) return graph;
  const copy = { id: newId, type: step.type, config: structuredClone(step.config) } as WorkflowStep;
  if (step.failureBranch) copy.failureBranch = true;
  return insertStep(graph, { kind: "after", stepId: id }, copy);
}

/** Every reachable step id in reading order: top-down, lanes left to right. */
export function orderedStepIds(graph: WorkflowStepGraph): string[] {
  return collect(graph, graph.entry);
}

/** Ids of the steps that run before `id` on its path from the entry. */
export function ancestorIds(graph: WorkflowStepGraph, id: string): string[] {
  const path: string[] = [];
  let ref = incomingRef(graph, id);
  const seen = new Set<string>([id]);
  while (ref && ref.kind !== "entry" && !seen.has(ref.from)) {
    seen.add(ref.from);
    path.unshift(ref.from);
    ref = incomingRef(graph, ref.from);
  }
  return path;
}

/** Drops steps the runner can never reach (leftovers from older editors). */
export function pruneUnreachable(graph: WorkflowStepGraph): WorkflowStepGraph {
  const keep = new Set(orderedStepIds(graph));
  return { ...graph, steps: Object.fromEntries(Object.entries(graph.steps).filter(([id]) => keep.has(id))) };
}

/** Reachable step count (what the 100-step limit counts after pruning). */
export const stepCount = (graph: WorkflowStepGraph): number => orderedStepIds(graph).length;

/** Rewrites every edge (and jump target) through `map`, e.g. when ids are regenerated. */
export function remapEdges(step: WorkflowStep, map: (id: string | undefined) => string | undefined): WorkflowStep {
  let out = step;
  for (const lane of lanesOf(step)) out = writeLane(out, lane, map(readLane(step, lane)));
  if (out.type === "jump_to") out = { ...out, config: { ...out.config, stepId: map(out.config.stepId) ?? "" } };
  return out;
}
