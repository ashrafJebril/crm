import { describe, expect, it } from "vitest";
import type { WorkflowStep, WorkflowStepGraph } from "./types";
import {
  ancestorIds,
  branchLaneImpact,
  dropLane,
  duplicateStep,
  insertStep,
  lanesOf,
  orderedStepIds,
  pruneUnreachable,
  remapEdges,
  removalImpact,
  removeStep,
  setBranchConfig,
  setFailureBranch,
  stepCount,
} from "./graph";

const msg = (id: string, next?: string): WorkflowStep => ({ id, type: "send_whatsapp", config: { message: id }, next });
const cond = (id: string, thenNext?: string, elseNext?: string): WorkflowStep => ({
  id,
  type: "condition",
  config: { field: "trigger.contact.lifecycle", operator: "equals", value: "lead" },
  thenNext,
  elseNext,
});
const graphOf = (entry: string | null, ...steps: WorkflowStep[]): WorkflowStepGraph => ({
  entry,
  steps: Object.fromEntries(steps.map((s) => [s.id, s])),
});

describe("insertStep", () => {
  it("inserts at the entry of an empty graph", () => {
    const g = insertStep(graphOf(null), { kind: "entry" }, msg("a"));
    expect(g.entry).toBe("a");
    expect(g.steps.a.next).toBeUndefined();
  });

  it("inserts at the entry and keeps the old first step after it", () => {
    const g = insertStep(graphOf("a", msg("a")), { kind: "entry" }, msg("n"));
    expect(g.entry).toBe("n");
    expect(g.steps.n.next).toBe("a");
  });

  it("inserts in the middle of a chain", () => {
    const g = insertStep(graphOf("a", msg("a", "b"), msg("b")), { kind: "after", stepId: "a" }, msg("n"));
    expect(g.steps.a.next).toBe("n");
    expect(g.steps.n.next).toBe("b");
  });

  it("inserts at the start of a branch lane", () => {
    const g = insertStep(graphOf("c", cond("c", "y"), msg("y")), { kind: "branch", conditionId: "c", branch: "then" }, msg("n"));
    const c = g.steps.c as Extract<WorkflowStep, { type: "condition" }>;
    expect(c.thenNext).toBe("n");
    expect(g.steps.n.next).toBe("y");
  });

  it("hangs the rest of the chain off the Yes lane when inserting a condition mid-chain", () => {
    const g = insertStep(graphOf("a", msg("a", "b"), msg("b")), { kind: "after", stepId: "a" }, cond("c"));
    const c = g.steps.c as Extract<WorkflowStep, { type: "condition" }>;
    expect(g.steps.a.next).toBe("c");
    expect(c.thenNext).toBe("b");
    expect(c.elseNext).toBeUndefined();
  });

  it("refuses to insert 'after' a condition, which has no single next", () => {
    const before = graphOf("c", cond("c"));
    expect(insertStep(before, { kind: "after", stepId: "c" }, msg("n"))).toBe(before);
  });

  it("does not mutate the input graph", () => {
    const before = graphOf("a", msg("a"));
    insertStep(before, { kind: "after", stepId: "a" }, msg("n"));
    expect(before.steps.a.next).toBeUndefined();
    expect(before.steps.n).toBeUndefined();
  });
});

describe("removeStep", () => {
  it("removes a middle step and reconnects its neighbours", () => {
    const { graph, removed } = removeStep(graphOf("a", msg("a", "b"), msg("b", "c"), msg("c")), "b");
    expect(removed).toEqual(["b"]);
    expect(graph.steps.a.next).toBe("c");
    expect(graph.steps.b).toBeUndefined();
  });

  it("removes the entry step and promotes the next one", () => {
    const { graph } = removeStep(graphOf("a", msg("a", "b"), msg("b")), "a");
    expect(graph.entry).toBe("b");
  });

  it("removes the only step", () => {
    const { graph } = removeStep(graphOf("a", msg("a")), "a");
    expect(graph).toEqual({ entry: null, steps: {} });
  });

  it("reconnects a step inside a branch lane", () => {
    const { graph } = removeStep(graphOf("c", cond("c", "y1", "n1"), msg("y1", "y2"), msg("y2"), msg("n1")), "y1");
    const c = graph.steps.c as Extract<WorkflowStep, { type: "condition" }>;
    expect(c.thenNext).toBe("y2");
    expect(c.elseNext).toBe("n1");
  });

  it("removing a condition keeps the Yes lane and drops the No lane", () => {
    const g = graphOf("a", msg("a", "c"), cond("c", "y1", "n1"), msg("y1"), msg("n1", "n2"), msg("n2"));
    expect(removalImpact(g, "c")).toEqual(["n1", "n2"]);
    const { graph, removed } = removeStep(g, "c");
    expect(removed.sort()).toEqual(["c", "n1", "n2"]);
    expect(graph.steps.a.next).toBe("y1");
    expect(Object.keys(graph.steps).sort()).toEqual(["a", "y1"]);
  });

  it("removing a condition with only a No lane keeps the No lane", () => {
    const { graph } = removeStep(graphOf("c", cond("c", undefined, "n1"), msg("n1")), "c");
    expect(graph.entry).toBe("n1");
  });

  it("returns the same graph for an unknown id", () => {
    const g = graphOf("a", msg("a"));
    expect(removeStep(g, "zz").graph).toBe(g);
  });
});

describe("duplicateStep", () => {
  it("copies a step right after itself with a deep-copied config", () => {
    const g = duplicateStep(graphOf("a", msg("a", "b"), msg("b")), "a", "a2");
    expect(g.steps.a.next).toBe("a2");
    expect(g.steps.a2.next).toBe("b");
    expect(g.steps.a2.config).toEqual(g.steps.a.config);
    expect(g.steps.a2.config).not.toBe(g.steps.a.config);
  });

  it("does not duplicate conditions", () => {
    const g = graphOf("c", cond("c"));
    expect(duplicateStep(g, "c", "c2")).toBe(g);
  });
});

describe("ordering helpers", () => {
  const g = graphOf("a", msg("a", "c"), cond("c", "y1", "n1"), msg("y1", "y2"), msg("y2"), msg("n1"));

  it("orders steps top-down, Yes lane before No lane", () => {
    expect(orderedStepIds(g)).toEqual(["a", "c", "y1", "y2", "n1"]);
  });

  it("lists the steps that run before a given step", () => {
    expect(ancestorIds(g, "y2")).toEqual(["a", "c", "y1"]);
    expect(ancestorIds(g, "n1")).toEqual(["a", "c"]);
    expect(ancestorIds(g, "a")).toEqual([]);
  });

  it("survives cycles in malformed graphs", () => {
    const loop = graphOf("a", msg("a", "b"), msg("b", "a"));
    expect(orderedStepIds(loop)).toEqual(["a", "b"]);
  });

  it("prunes steps that cannot be reached from the entry", () => {
    const pruned = pruneUnreachable(graphOf("a", msg("a"), msg("orphan")));
    expect(Object.keys(pruned.steps)).toEqual(["a"]);
  });
});

// ── respond.io parity: multi-branch, failure and timeout lanes ───────────────

const branch = (id: string, lanes: Record<string, string | undefined>, elseNext?: string): WorkflowStep => ({
  id,
  type: "branch",
  config: {
    branches: Object.keys(lanes).map((b) => ({ id: b, label: b, match: "all" as const, conditions: [{ category: "tag" as const, operator: "has_any" as const, value: [b] }] })),
  },
  branchNext: Object.fromEntries(Object.entries(lanes).filter(([, v]) => v)) as Record<string, string>,
  elseNext,
});
const http = (id: string, next?: string, onFailure?: string): WorkflowStep => ({ id, type: "http_request", config: { method: "GET", url: "https://x.test" }, next, onFailure });
const ask = (id: string, next?: string, onTimeout?: string): WorkflowStep => ({
  id,
  type: "ask_question",
  config: { text: "?", type: "text", timeoutMinutes: 60 },
  next,
  onTimeout,
});

describe("lanesOf", () => {
  it("lists the lanes each kind of step has", () => {
    expect(lanesOf(msg("a"))).toEqual(["next"]);
    expect(lanesOf(cond("c"))).toEqual(["then", "else"]);
    expect(lanesOf(branch("b", { x: undefined, y: undefined }))).toEqual(["branch:x", "branch:y", "else"]);
    expect(lanesOf(http("h"))).toEqual(["next", "failure"]);
    expect(lanesOf(ask("q"))).toEqual(["next", "failure", "timeout"]);
    expect(lanesOf({ ...msg("a"), failureBranch: true })).toEqual(["next", "failure"]);
  });
});

describe("branch lanes", () => {
  it("inserts on a branch lane and an else lane", () => {
    let g = graphOf("b", branch("b", { x: undefined, y: undefined }));
    g = insertStep(g, { kind: "lane", stepId: "b", lane: "branch:y" }, msg("ny"));
    g = insertStep(g, { kind: "lane", stepId: "b", lane: "else" }, msg("ne"));
    const b = g.steps.b as Extract<WorkflowStep, { type: "branch" }>;
    expect(b.branchNext).toEqual({ y: "ny" });
    expect(b.elseNext).toBe("ne");
    expect(orderedStepIds(g)).toEqual(["b", "ny", "ne"]);
  });

  it("a new branch step inherits the rest of the chain on its first branch", () => {
    const g = insertStep(graphOf("a", msg("a", "z"), msg("z")), { kind: "after", stepId: "a" }, branch("b", { x: undefined }));
    expect((g.steps.b as Extract<WorkflowStep, { type: "branch" }>).branchNext).toEqual({ x: "z" });
    expect(g.steps.a.next).toBe("b");
  });

  it("removing a branch step keeps its first non-empty lane and deletes the rest", () => {
    const g = graphOf("a", msg("a", "b"), branch("b", { x: undefined, y: "y1" }, "e1"), msg("y1", "y2"), msg("y2"), msg("e1"));
    expect(removalImpact(g, "b")).toEqual(["e1"]);
    const { graph, removed } = removeStep(g, "b");
    expect(graph.steps.a.next).toBe("y1");
    expect(removed.sort()).toEqual(["b", "e1"]);
  });

  it("removing a branch from the config deletes its lane", () => {
    const g = graphOf("b", branch("b", { x: "x1", y: "y1" }), msg("x1", "x2"), msg("x2"), msg("y1"));
    expect(branchLaneImpact(g, "b", "x")).toEqual(["x1", "x2"]);
    const step = g.steps.b as Extract<WorkflowStep, { type: "branch" }>;
    const next = setBranchConfig(g, "b", { branches: step.config.branches.filter((b) => b.id !== "x") });
    expect(Object.keys(next.steps).sort()).toEqual(["b", "y1"]);
    expect((next.steps.b as Extract<WorkflowStep, { type: "branch" }>).branchNext).toEqual({ y: "y1" });
  });

  it("orders steps lane by lane, branches first then else", () => {
    const g = graphOf("b", branch("b", { x: "x1", y: "y1" }, "e1"), msg("x1"), msg("y1"), msg("e1"));
    expect(orderedStepIds(g)).toEqual(["b", "x1", "y1", "e1"]);
  });
});

describe("failure and timeout lanes", () => {
  it("inserts on the failure lane of an HTTP request", () => {
    const g = insertStep(graphOf("h", http("h")), { kind: "lane", stepId: "h", lane: "failure" }, msg("f"));
    expect(g.steps.h.onFailure).toBe("f");
    expect(g.steps.h.next).toBeUndefined();
  });

  it("ignores a lane the step doesn't have", () => {
    const g = graphOf("a", msg("a"));
    expect(insertStep(g, { kind: "lane", stepId: "a", lane: "failure" }, msg("f"))).toBe(g);
    expect(insertStep(g, { kind: "lane", stepId: "a", lane: "timeout" }, msg("f"))).toBe(g);
  });

  it("removing a step with a failure lane keeps next and deletes the failure lane", () => {
    const g = graphOf("h", http("h", "ok", "bad"), msg("ok"), msg("bad"));
    expect(removalImpact(g, "h")).toEqual(["bad"]);
    const { graph } = removeStep(g, "h");
    expect(graph.entry).toBe("ok");
    expect(graph.steps.bad).toBeUndefined();
  });

  it("removing a question deletes both its failure and timeout lanes", () => {
    const q = { ...ask("q", "ok", "late"), onFailure: "bad" } as WorkflowStep;
    const g = graphOf("q", q, msg("ok"), msg("late"), msg("bad"));
    expect(removalImpact(g, "q").sort()).toEqual(["bad", "late"]);
  });

  it("the opt-in failure lane turns on and off; off deletes its steps", () => {
    let g = graphOf("a", msg("a"));
    g = setFailureBranch(g, "a", true);
    expect(g.steps.a.failureBranch).toBe(true);
    g = insertStep(g, { kind: "lane", stepId: "a", lane: "failure" }, msg("f"));
    expect(g.steps.a.onFailure).toBe("f");
    g = setFailureBranch(g, "a", false);
    expect(g.steps.a.failureBranch).toBeUndefined();
    expect(g.steps.a.onFailure).toBeUndefined();
    expect(g.steps.f).toBeUndefined();
  });

  it("dropLane deletes everything on one lane", () => {
    const g = dropLane(graphOf("q", ask("q", "ok", "t1"), msg("ok"), msg("t1", "t2"), msg("t2")), "q", "timeout");
    expect(Object.keys(g.steps).sort()).toEqual(["ok", "q"]);
  });

  it("duplicates the opt-in failure flag but not the failure lane", () => {
    const g = duplicateStep(graphOf("a", { ...msg("a"), failureBranch: true, onFailure: "f" } as WorkflowStep, msg("f")), "a", "a2");
    expect(g.steps.a.next).toBe("a2");
    expect(g.steps.a2.failureBranch).toBe(true);
    expect(g.steps.a2.onFailure).toBeUndefined();
  });
});

describe("jump_to", () => {
  it("is not an edge: its target is not counted as a child", () => {
    const g = graphOf("a", msg("a", "j"), { id: "j", type: "jump_to", config: { stepId: "a", maxJumps: 2 } }, msg("orphan"));
    expect(orderedStepIds(g)).toEqual(["a", "j"]);
    expect(pruneUnreachable(g).steps.orphan).toBeUndefined();
  });
});

describe("stepCount and remapEdges", () => {
  it("counts reachable steps only", () => {
    expect(stepCount(graphOf("a", msg("a", "b"), msg("b"), msg("orphan")))).toBe(2);
  });

  it("remaps every lane and the jump target", () => {
    const map = (id: string | undefined) => (id ? `n_${id}` : undefined);
    const q = remapEdges({ ...ask("q", "a", "t"), onFailure: "f" } as WorkflowStep, map);
    expect([q.next, q.onFailure, (q as Extract<WorkflowStep, { type: "ask_question" }>).onTimeout]).toEqual(["n_a", "n_f", "n_t"]);
    const b = remapEdges(branch("b", { x: "x1" }, "e1"), map) as Extract<WorkflowStep, { type: "branch" }>;
    expect(b.branchNext).toEqual({ x: "n_x1" });
    expect(b.elseNext).toBe("n_e1");
    const j = remapEdges({ id: "j", type: "jump_to", config: { stepId: "a", maxJumps: 1 } }, map);
    expect(j.config).toEqual({ stepId: "n_a", maxJumps: 1 });
  });
});
