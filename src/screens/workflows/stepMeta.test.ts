import { describe, expect, it } from "vitest";
import { makeTx } from "@/lib/tx";
import type { WorkflowStep, WorkflowStepGraph } from "./types";
import {
  countIssues,
  renderSample,
  splitTemplate,
  summarizeStep,
  summarizeTrigger,
  validateStep,
  validateTrigger,
  variablesFor,
} from "./stepMeta";

const tx = makeTx("en");
const ctx = { tx, variableLabel: (p: string) => (p === "trigger.contact.lifecycle" ? "Contact lifecycle" : p), stageLabel: (id: string) => (id === "s1" ? "Sales / Won" : undefined) };

describe("summarizeStep", () => {
  it("describes a condition with the field label", () => {
    const step: WorkflowStep = { id: "c", type: "condition", config: { field: "trigger.contact.lifecycle", operator: "equals", value: "lead" } };
    expect(summarizeStep(step, ctx)).toBe("Contact lifecycle equals “lead”");
  });

  it("keeps variable tokens in a message summary and truncates long text", () => {
    const step: WorkflowStep = { id: "m", type: "send_whatsapp", config: { message: "Hi {{trigger.contact.name}}, " + "x".repeat(200) } };
    const s = summarizeStep(step, ctx);
    expect(s.startsWith("Hi {{trigger.contact.name}}, ")).toBe(true);
    expect(s.endsWith("…")).toBe(true);
    expect(s.length).toBeLessThan(100);
  });

  it("collapses newlines in a message summary", () => {
    const step: WorkflowStep = { id: "m", type: "send_whatsapp", config: { message: "Hi\n\nthere" } };
    expect(summarizeStep(step, ctx)).toBe("Hi there");
  });

  it("describes delays with singular and plural units", () => {
    expect(summarizeStep({ id: "d", type: "delay", config: { amount: 1, unit: "hours" } }, ctx)).toBe("Wait 1 hour");
    expect(summarizeStep({ id: "d", type: "delay", config: { amount: 3, unit: "days" } }, ctx)).toBe("Wait 3 days");
  });

  it("describes CRM updates, resolving stage names", () => {
    expect(summarizeStep({ id: "u", type: "update_data", config: { operation: "add_tag", tag: "vip" } }, ctx)).toBe("Add tag “vip”");
    expect(summarizeStep({ id: "u", type: "update_data", config: { operation: "move_ticket_stage", stageId: "s1" } }, ctx)).toBe("Move ticket to Sales / Won");
    expect(summarizeStep({ id: "u", type: "update_data", config: { operation: "update_contact_field", field: "lifecycle", value: "customer" } }, ctx)).toBe("Set Lifecycle to “customer”");
  });

  it("returns a placeholder when nothing is configured yet", () => {
    expect(summarizeStep({ id: "a", type: "ask_agent", config: { prompt: "" } }, ctx)).toBe("Not set up yet");
  });
});

describe("validateStep", () => {
  it("matches the backend's strict activation rules", () => {
    expect(validateStep({ id: "m", type: "send_whatsapp", config: { message: "  " } }, tx)).toBe("Message is empty");
    expect(validateStep({ id: "c", type: "condition", config: { field: "", operator: "equals", value: "x" } }, tx)).toBe("Pick a field to check");
    expect(validateStep({ id: "c", type: "condition", config: { field: "a", operator: "equals", value: "" } }, tx)).toBe("Enter a value to compare");
    expect(validateStep({ id: "d", type: "delay", config: { amount: 0, unit: "hours" } }, tx)).toBe("Wait time must be more than 0");
    expect(validateStep({ id: "u", type: "update_data", config: { operation: "move_ticket_stage", stageId: "" } }, tx)).toBe("Pick a stage");
    expect(validateStep({ id: "m", type: "send_whatsapp", config: { message: "hi" } }, tx)).toBeNull();
  });

  it("flags a schedule trigger without a cron expression", () => {
    expect(validateTrigger("schedule", {}, tx)).toBe("Set when it runs");
    expect(validateTrigger("schedule", { cron: "0 9 * * *" }, tx)).toBeNull();
    expect(validateTrigger("contact_created", {}, tx)).toBeNull();
  });

  it("counts issues across reachable steps and the trigger", () => {
    const graph: WorkflowStepGraph = {
      entry: "a",
      steps: {
        a: { id: "a", type: "send_whatsapp", config: { message: "" }, next: "b" },
        b: { id: "b", type: "ask_agent", config: { prompt: "" } },
        orphan: { id: "orphan", type: "ask_agent", config: { prompt: "" } },
      },
    };
    expect(countIssues(graph, "schedule", {}, tx)).toBe(3);
  });
});

describe("summarizeTrigger", () => {
  it("describes schedule and stage triggers", () => {
    expect(summarizeTrigger("schedule", { cron: "0 9 * * *", timezone: "Asia/Amman" }, ctx)).toBe("0 9 * * * · Asia/Amman");
    expect(summarizeTrigger("ticket_stage_changed", { stageId: "s1" }, ctx)).toBe("Into Sales / Won");
    expect(summarizeTrigger("ticket_stage_changed", {}, ctx)).toBe("Any stage");
  });
});

describe("variables", () => {
  it("offers trigger variables plus answers from earlier AI steps", () => {
    const graph: WorkflowStepGraph = {
      entry: "ai",
      steps: {
        ai: { id: "ai", type: "ask_agent", config: { prompt: "?" }, next: "m" },
        m: { id: "m", type: "send_whatsapp", config: { message: "" } },
      },
    };
    const vars = variablesFor("contact_created", graph, "m", tx);
    expect(vars.map((v) => v.path)).toContain("trigger.contact.name");
    expect(vars.map((v) => v.path)).toContain("steps.ai.answer");
    expect(variablesFor("contact_created", graph, "ai", tx).map((v) => v.path)).not.toContain("steps.ai.answer");
  });

  it("splits a template into text and variable parts", () => {
    expect(splitTemplate("Hi {{ trigger.contact.name }}!")).toEqual([
      { kind: "text", text: "Hi " },
      { kind: "var", path: "trigger.contact.name" },
      { kind: "text", text: "!" },
    ]);
  });

  it("fills a preview with sample values", () => {
    expect(renderSample("Hi {{trigger.contact.name}} from {{unknown.path}}")).toBe("Hi Lina from [unknown.path]");
  });
});

// ── respond.io parity steps and triggers ─────────────────────────────────────

describe("validateStep (parity steps)", () => {
  const v = (step: WorkflowStep, graph?: WorkflowStepGraph) => validateStep(step, tx, graph);

  it("caps a wait at 7 days", () => {
    expect(v({ id: "d", type: "delay", config: { amount: 7, unit: "days" } })).toBeNull();
    expect(v({ id: "d", type: "delay", config: { amount: 8, unit: "days" } })).toMatch(/7 days/);
    expect(v({ id: "d", type: "delay", config: { amount: 30, unit: "seconds" } })).toBeNull();
  });

  it("needs a team member or team when assigning to one", () => {
    expect(v({ id: "a", type: "assign", config: { target: "user" } })).toBe("Pick a team member");
    expect(v({ id: "a", type: "assign", config: { target: "team", teamId: "" } })).toBe("Pick a team");
    expect(v({ id: "a", type: "assign", config: { target: "ai" } })).toBeNull();
    expect(v({ id: "a", type: "assign", config: { target: "unassign" } })).toBeNull();
  });

  it("checks the jump target exists in the graph", () => {
    const jump: WorkflowStep = { id: "j", type: "jump_to", config: { stepId: "a", maxJumps: 3 } };
    const g: WorkflowStepGraph = { entry: "a", steps: { a: { id: "a", type: "send_whatsapp", config: { message: "x" }, next: "j" }, j: jump } };
    expect(v(jump, g)).toBeNull();
    expect(v({ ...jump, config: { stepId: "gone", maxJumps: 3 } }, g)).toBe("The jump target was deleted");
    expect(v({ ...jump, config: { stepId: "", maxJumps: 3 } })).toMatch(/Pick the step/);
    expect(v({ ...jump, config: { stepId: "a", maxJumps: 11 } }, g)).toMatch(/1 to 10/);
  });

  it("validates HTTP requests", () => {
    const base: WorkflowStep = { id: "h", type: "http_request", config: { method: "POST", url: "https://api.test/x" } };
    expect(v(base)).toBeNull();
    expect(v({ ...base, config: { method: "POST", url: "" } })).toBe("Enter the URL");
    expect(v({ ...base, config: { method: "POST", url: "ftp://x" } })).toMatch(/http/);
    expect(v({ ...base, config: { method: "POST", url: "https://x", headers: [{ key: "", value: "1" }] } })).toMatch(/header/);
    expect(v({ ...base, config: { method: "POST", url: "https://x", mappings: [{ path: "id", var: "orderId" }] } })).toMatch(/\$/);
    expect(v({ ...base, config: { method: "POST", url: "https://x", mappings: [{ path: "$.id", var: "orderId" }] } })).toBeNull();
  });

  it("validates questions", () => {
    const q: WorkflowStep = { id: "q", type: "ask_question", config: { text: "Size?", type: "choice", options: ["S", "M"], timeoutMinutes: 60 } };
    expect(v(q)).toBeNull();
    expect(v({ ...q, config: { ...q.config, options: ["S"] } })).toMatch(/two options/);
    expect(v({ ...q, config: { ...q.config, options: ["S", "x".repeat(21)] } })).toMatch(/20 characters/);
    expect(v({ ...q, config: { ...q.config, timeoutMinutes: 0 } })).toMatch(/7 days/);
    expect(v({ ...q, config: { ...q.config, saveTo: { kind: "var", key: "1bad" } } })).toMatch(/variable name/);
  });

  it("validates date and time checks", () => {
    const d: WorkflowStep = { id: "t", type: "date_time", config: { timezone: "Asia/Amman", mode: "business_hours", hours: { sun: [{ from: "09:00", to: "17:00" }] } } };
    expect(v(d)).toBeNull();
    expect(v({ ...d, config: { timezone: "Mars/Base", mode: "business_hours", hours: { sun: [{ from: "09:00", to: "17:00" }] } } })).toMatch(/time zone/);
    expect(v({ ...d, config: { timezone: "Asia/Amman", mode: "business_hours", hours: {} } })).toMatch(/at least one day/);
    expect(v({ ...d, config: { timezone: "UTC", mode: "date_range", from: "2027-01-02T10:00", to: "2027-01-01T10:00" } })).toMatch(/before/);
  });

  it("validates branches", () => {
    const b: WorkflowStep = { id: "b", type: "branch", config: { branches: [{ id: "x", label: "VIP", match: "all", conditions: [] }] } };
    expect(v(b)).toMatch(/needs a condition/);
    expect(
      v({ ...b, config: { branches: [{ id: "x", label: "VIP", match: "all", conditions: [{ category: "tag", operator: "has_any", value: ["vip"] }] }] } }),
    ).toBeNull();
    expect(v({ ...b, config: { branches: [] } })).toMatch(/at least one/);
  });

  it("validates the CRM and integration steps", () => {
    expect(v({ id: "l", type: "update_lifecycle", config: { key: "" } })).toBe("Pick a stage");
    expect(v({ id: "l", type: "update_lifecycle", config: { key: null } })).toBeNull();
    expect(v({ id: "c", type: "send_capi_event", config: { eventName: "Purchase", value: "" } })).toMatch(/purchase value/);
    expect(v({ id: "c", type: "send_capi_event", config: { eventName: "Lead" } })).toBeNull();
    expect(v({ id: "o", type: "create_order", config: { value: "" } })).toMatch(/order value/);
    expect(v({ id: "n", type: "add_comment", config: { text: " " } })).toMatch(/empty/);
    expect(v({ id: "w", type: "trigger_workflow", config: { workflowId: "" } })).toMatch(/workflow/);
  });

  it("accepts several field updates, standard and custom", () => {
    const step: WorkflowStep = {
      id: "u",
      type: "update_data",
      config: { operation: "update_contact_field", fields: [{ field: "email", value: "{{vars.email}}" }, { field: "custom:plan", value: "gold" }] },
    };
    expect(v(step)).toBeNull();
    expect(v({ ...step, config: { operation: "update_contact_field", fields: [] } })).toMatch(/Add a field/);
    expect(v({ ...step, config: { operation: "update_contact_field", fields: [{ field: "", value: "x" }] } })).toMatch(/every row/);
  });
});

describe("parity triggers", () => {
  it("validates generic trigger conditions and the webhook mapping", () => {
    expect(validateTrigger("conversation_opened", { conditions: [{ path: "", operator: "equals", value: "x" }] }, tx)).toMatch(/field path/);
    expect(validateTrigger("conversation_opened", { conditions: Array.from({ length: 11 }, () => ({ path: "a", operator: "exists" })) }, tx)).toMatch(/10/);
    expect(validateTrigger("webhook", { identifier: { type: "phone", path: "" } }, tx)).toMatch(/JSON path/);
    expect(validateTrigger("webhook", { variables: [{ path: "$.order.id", var: "orderId" }] }, tx)).toBeNull();
    expect(validateTrigger("order_created", { minValue: "abc" }, tx)).toMatch(/number/);
    expect(validateTrigger("order_created", { minValue: 10 }, tx)).toBeNull();
  });

  it("summarizes every parity trigger without crashing", () => {
    for (const [type, config] of [
      ["conversation_opened", { sources: ["contact"] }],
      ["conversation_closed", { categoryNames: ["Lost"] }],
      ["contact_tag_updated", { tags: ["vip"], action: "added" }],
      ["contact_field_updated", { fields: ["email"] }],
      ["lifecycle_updated", { stages: ["customer"] }],
      ["click_to_chat_ad", { adIds: ["123"] }],
      ["order_created", { minValue: 10 }],
      ["manual", {}],
      ["shortcut", {}],
    ] as const) {
      expect(summarizeTrigger(type, config as Record<string, unknown>, ctx)).toBeTruthy();
    }
  });
});

describe("variablesFor (parity outputs)", () => {
  it("offers answers and saved variables from earlier steps only", () => {
    const graph: WorkflowStepGraph = {
      entry: "q",
      steps: {
        q: { id: "q", type: "ask_question", config: { text: "Email?", type: "email", saveTo: { kind: "var", key: "email" }, timeoutMinutes: 60 }, next: "h" },
        h: { id: "h", type: "http_request", config: { method: "GET", url: "https://x", saveStatusAs: "code", mappings: [{ path: "$.id", var: "crmId" }] }, next: "m" },
        m: { id: "m", type: "send_whatsapp", config: { message: "" } },
      },
    };
    const atM = variablesFor("manual", graph, "m", tx).map((x) => x.path);
    expect(atM).toEqual(expect.arrayContaining(["steps.q.answer", "vars.email", "steps.h.status", "vars.code", "vars.crmId"]));
    const atH = variablesFor("manual", graph, "h", tx).map((x) => x.path);
    expect(atH).toContain("vars.email");
    expect(atH).not.toContain("vars.crmId");
  });

  it("adds webhook variables from the trigger mapping", () => {
    const paths = variablesFor("webhook", { entry: null, steps: {} }, null, tx, { variables: [{ path: "$.order.id", var: "orderId" }] }).map((x) => x.path);
    expect(paths).toContain("vars.orderId");
  });
});

describe("countIssues (limits)", () => {
  it("counts going over 100 steps as an issue", () => {
    const steps: Record<string, WorkflowStep> = {};
    for (let i = 0; i < 101; i++) steps[`s${i}`] = { id: `s${i}`, type: "send_whatsapp", config: { message: "x" }, next: i < 100 ? `s${i + 1}` : undefined };
    expect(countIssues({ entry: "s0", steps }, "manual", {}, tx)).toBe(1);
  });
});
