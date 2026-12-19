import { describe, expect, it } from "vitest";
import { makeTx } from "@/lib/tx";
import { orderedStepIds } from "./graph";
import { validateStep, validateTrigger } from "./stepMeta";
import { instantiateTemplate, templateIncomplete, WORKFLOW_TEMPLATES, type WorkflowTemplate } from "./templates";
import type { WorkflowStep } from "./types";

/** What an unfinished template still asks for, by the kind of step it leaves open. */
const expectedIssues = (tpl: WorkflowTemplate, steps: WorkflowStep[]): string[] => {
  if (!templateIncomplete(tpl)) return [];
  if (steps.some((s) => s.type === "send_whatsapp_template")) return ["Pick an approved template"];
  return ["Pick a team"];
};

const tx = makeTx("en");
let n = 0;
const newId = () => `s${++n}`;

describe("workflow templates", () => {
  it("have unique ids", () => {
    const ids = WORKFLOW_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  for (const tpl of WORKFLOW_TEMPLATES) {
    describe(tpl.id, () => {
      const { draft } = instantiateTemplate(tpl, { tx, newId, wonStageId: "stage_won" });

      it("installs as a connected graph with every step reachable", () => {
        expect(draft.graph.entry).not.toBeNull();
        expect(orderedStepIds(draft.graph).sort()).toEqual(Object.keys(draft.graph.steps).sort());
      });

      it(templateIncomplete(tpl) ? "only needs its one setup choice made" : "is complete enough to publish right away", () => {
        const steps = Object.values(draft.graph.steps);
        const issues = steps.map((step) => validateStep(step, tx, draft.graph)).filter(Boolean);
        expect(issues).toEqual(expectedIssues(tpl, steps));
        expect(validateTrigger(draft.triggerType, draft.triggerConfig, tx)).toBeNull();
      });

      it("gets fresh step ids, consistent with each step's id field", () => {
        for (const [id, step] of Object.entries(draft.graph.steps)) expect(step.id).toBe(id);
      });
    });
  }

  it("rewrites references to earlier steps when ids are regenerated", () => {
    const tpl = {
      ...WORKFLOW_TEMPLATES[0],
      steps: {
        entry: "ask",
        steps: {
          ask: { id: "ask", type: "ask_agent" as const, config: { prompt: "Summarise" }, next: "say" },
          say: { id: "say", type: "send_whatsapp" as const, config: { message: "AI says: {{steps.ask.answer}}" } },
        },
      },
    };
    const { draft } = instantiateTemplate(tpl, { tx, newId, wonStageId: null });
    const [askId, sayId] = orderedStepIds(draft.graph);
    expect(draft.graph.steps[askId].next).toBe(sayId);
    expect(draft.graph.steps[sayId].config).toEqual({ message: `AI says: {{steps.${askId}.answer}}` });
  });

  it("points the deal-won template at the workspace's Won stage", () => {
    const tpl = WORKFLOW_TEMPLATES.find((t) => t.triggerType === "ticket_stage_changed")!;
    const { draft, needsStage } = instantiateTemplate(tpl, { tx, newId, wonStageId: "stage_won" });
    expect(draft.triggerConfig).toEqual({ stageId: "stage_won" });
    expect(needsStage).toBe(false);
  });

  it("flags the deal-won template when no Won stage exists", () => {
    const tpl = WORKFLOW_TEMPLATES.find((t) => t.triggerType === "ticket_stage_changed")!;
    const { draft, needsStage } = instantiateTemplate(tpl, { tx, newId, wonStageId: null });
    expect(draft.triggerConfig).toEqual({});
    expect(needsStage).toBe(true);
  });

  it("opens setup templates on the step that needs attention", () => {
    for (const tpl of WORKFLOW_TEMPLATES.filter((t) => templateIncomplete(t))) {
      const { draft, focusStepId, setupNote } = instantiateTemplate(tpl, { tx, newId, wonStageId: null });
      const focused = draft.graph.steps[focusStepId!];
      expect(focused).toBeDefined();
      expect(validateStep(focused, tx)).not.toBeNull();
      expect(setupNote).toBeTruthy();
      if (focused.type === "send_whatsapp_template") expect(setupNote).toMatch(/\{\{1\}\}/);
    }
  });

  it("opens complete templates without a focused step, even with an advice note", () => {
    const tpl = WORKFLOW_TEMPLATES.find((t) => t.id === "purchase-capi")!;
    const { focusStepId, setupNote } = instantiateTemplate(tpl, { tx, newId, wonStageId: null });
    expect(templateIncomplete(tpl)).toBe(false);
    expect(focusStepId).toBeNull();
    expect(setupNote).toMatch(/Value/);
  });

  it("carries the template's trigger filters into the draft", () => {
    const byId = (id: string) => instantiateTemplate(WORKFLOW_TEMPLATES.find((t) => t.id === id)!, { tx, newId, wonStageId: null }).draft;
    expect(byId("welcome-message").triggerConfig).toEqual({ sources: ["contact"] });
    expect(byId("purchase-capi").triggerConfig).toEqual({ stages: ["customer"], includeCleared: false });
    expect(byId("closed-lost").triggerConfig).toEqual({ categoryNames: ["Lost"] });
    // Installing twice must not share the filter object.
    const a = byId("welcome-message");
    (a.triggerConfig.sources as string[]).push("user");
    expect(byId("welcome-message").triggerConfig).toEqual({ sources: ["contact"] });
  });

  it("ships the respond.io-style starter templates", () => {
    const ids = WORKFLOW_TEMPLATES.map((t) => t.id);
    for (const id of ["welcome-message", "away-message", "round-robin-team", "ctc-ad-ai", "purchase-capi", "closed-lost"]) expect(ids).toContain(id);
  });

  it("wires the away message on the outside-hours lane", () => {
    const tpl = WORKFLOW_TEMPLATES.find((t) => t.id === "away-message")!;
    const { draft } = instantiateTemplate(tpl, { tx, newId, wonStageId: null });
    const hours = draft.graph.steps[draft.graph.entry!];
    expect(hours.type).toBe("date_time");
    expect(hours.next).toBeUndefined();
    expect(draft.graph.steps[hours.onFailure!].type).toBe("send_whatsapp");
  });

  it("moves conversations closed as Lost to the lost lifecycle stage", () => {
    const tpl = WORKFLOW_TEMPLATES.find((t) => t.id === "closed-lost")!;
    const { draft } = instantiateTemplate(tpl, { tx, newId, wonStageId: null });
    expect(draft.triggerType).toBe("conversation_closed");
    expect(Object.values(draft.graph.steps)).toEqual([expect.objectContaining({ type: "update_lifecycle", config: { key: "churned" } })]);
  });

  it("remaps every lane and jump target when ids are regenerated", () => {
    const tpl: WorkflowTemplate = {
      ...WORKFLOW_TEMPLATES[0],
      triggerConfig: undefined,
      steps: {
        entry: "q",
        steps: {
          q: { id: "q", type: "ask_question", config: { text: "Size?", type: "text", timeoutMinutes: 60 }, next: "br", onFailure: "bad", onTimeout: "late" },
          br: {
            id: "br",
            type: "branch",
            config: { branches: [{ id: "b1", label: "Big", match: "all", conditions: [{ category: "variable", field: "steps.q.answer", operator: "equals", value: "L" }] }] },
            branchNext: { b1: "big" },
            elseNext: "loop",
          },
          big: { id: "big", type: "send_whatsapp", config: { message: "Big: {{steps.q.answer}}" } },
          loop: { id: "loop", type: "jump_to", config: { stepId: "q", maxJumps: 2 } },
          bad: { id: "bad", type: "add_comment", config: { text: "invalid" } },
          late: { id: "late", type: "close_conversation", config: {} },
        },
      },
    };
    const { draft } = instantiateTemplate(tpl, { tx, newId, wonStageId: null });
    const g = draft.graph;
    const q = g.steps[g.entry!] as Extract<WorkflowStep, { type: "ask_question" }>;
    const br = g.steps[q.next!] as Extract<WorkflowStep, { type: "branch" }>;
    expect(br.type).toBe("branch");
    expect(g.steps[q.onFailure!].type).toBe("add_comment");
    expect(g.steps[q.onTimeout!].type).toBe("close_conversation");
    const big = g.steps[br.branchNext!.b1];
    expect(big.config).toEqual({ message: `Big: {{steps.${q.id}.answer}}` });
    expect(br.config.branches[0].conditions[0].field).toBe(`steps.${q.id}.answer`);
    const loop = g.steps[br.elseNext!] as Extract<WorkflowStep, { type: "jump_to" }>;
    expect(loop.config.stepId).toBe(q.id);
    expect(Object.keys(g.steps)).not.toContain("q");
  });

  it("pre-fills the receipt template's variables from the sale", () => {
    const tpl = WORKFLOW_TEMPLATES.find((t) => t.triggerType === "sale_completed")!;
    const { draft } = instantiateTemplate(tpl, { tx, newId, wonStageId: null });
    const step = Object.values(draft.graph.steps).find((s) => s.type === "send_whatsapp_template")!;
    expect((step.config as { variables: string[] }).variables).toEqual([
      "{{trigger.contact.name}}",
      "{{trigger.sale.receiptNumber}}",
      "{{trigger.sale.itemsText}}",
      "{{trigger.sale.total}} {{trigger.sale.currency}}",
    ]);
  });

  it("writes customer-facing text in the chosen language", () => {
    const ar = makeTx("ar");
    const tpl = WORKFLOW_TEMPLATES.find((t) => t.id === "request-received")!;
    const { draft } = instantiateTemplate(tpl, { tx: ar, newId, wonStageId: null });
    const msg = Object.values(draft.graph.steps).find((s) => s.type === "send_whatsapp")!;
    expect((msg.config as { message: string }).message).toMatch(/[؀-ۿ]/);
    expect(draft.name).toMatch(/[؀-ۿ]/);
  });
});
