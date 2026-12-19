import { delayMs, edgesOf, hasFailureLane, MAX_STEPS, Step, validateStepGraph } from "./workflow-steps";

const one = (step: Record<string, unknown>) => ({ entry: "s1", steps: { s1: { id: "s1", ...step } } });
const ok = (step: Record<string, unknown>, strict = true) => expect(() => validateStepGraph(one(step), { strict })).not.toThrow();
const no = (step: Record<string, unknown>, err: RegExp, strict = true) => expect(() => validateStepGraph(one(step), { strict })).toThrow(err);

describe("parity steps: validation", () => {
  it("accepts a complete example of every new step", () => {
    ok({ type: "assign", config: { target: "team", teamId: "t1", mode: "round_robin", onlineOnly: true } });
    ok({ type: "assign", config: { target: "ai" } });
    ok({ type: "open_conversation", config: {} });
    ok({ type: "close_conversation", config: { categoryName: "Lost", summary: "Price {{vars.x}}" } });
    ok({ type: "add_comment", config: { text: "Hi @[Roaa](user:u1)", mentions: ["u2"] } });
    ok({ type: "trigger_workflow", config: { workflowId: "wf2" } });
    ok({ type: "date_time", config: { timezone: "Asia/Amman", mode: "business_hours", hours: { sun: [{ from: "09:00", to: "17:00" }], fri: [{ from: "22:00", to: "02:00" }] } } });
    ok({ type: "date_time", config: { timezone: "UTC", mode: "date_range", from: "2026-12-24T00:00", to: "2026-12-26T00:00" } });
    ok({ type: "http_request", config: { method: "POST", url: "https://api.example.com/{{vars.id}}", headers: [{ key: "X-Key", value: "1" }], body: "{}", saveStatusAs: "status", mappings: [{ path: "$.data[0].id", var: "remote_id" }] } });
    ok({ type: "update_lifecycle", config: { key: "customer" } });
    ok({ type: "update_lifecycle", config: { key: null } });
    ok({ type: "send_capi_event", config: { eventName: "Purchase", value: "{{trigger.order.value}}", currency: "JOD" } });
    ok({ type: "send_capi_event", config: { eventName: "Lead" } });
    ok({ type: "create_order", config: { value: "25.5", currency: "JOD" } });
    ok({ type: "ask_question", config: { text: "Pick one", type: "choice", options: ["Yes", "No"], saveTo: { kind: "var", key: "answer" }, timeoutMinutes: 60 } });
    ok({ type: "ask_question", config: { text: "Email?", type: "email", saveTo: { kind: "field", key: "email" }, timeoutMinutes: 10080 } });
    ok({ type: "branch", config: { branches: [{ id: "b1", label: "VIP", match: "all", conditions: [{ category: "tag", operator: "has_any", value: ["vip"] }] }] } });
    ok({ type: "update_data", config: { operation: "update_contact_field", fields: [{ field: "email", value: "{{vars.email}}" }, { field: "custom:city", value: "Amman" }] } });
    ok({ type: "delay", config: { amount: 30, unit: "seconds" } });
  });

  it("drafts may leave text fields empty; activation may not", () => {
    ok({ type: "add_comment", config: { text: "" } }, false);
    no({ type: "add_comment", config: { text: "" } }, /add_comment.text/);
    ok({ type: "http_request", config: { method: "GET", url: "" } }, false);
    no({ type: "http_request", config: { method: "GET", url: "" } }, /url/);
    ok({ type: "branch", config: { branches: [] } }, false);
    no({ type: "branch", config: { branches: [] } }, /at least one branch/);
  });

  it.each([
    [{ type: "assign", config: { target: "bot" } }, /assign.target/],
    [{ type: "assign", config: { target: "user" } }, /userId/],
    [{ type: "assign", config: { target: "team", teamId: "t", mode: "random" } }, /assign.mode/],
    [{ type: "jump_to", config: { stepId: "s1", maxJumps: 11 } }, /maxJumps/],
    [{ type: "jump_to", config: { stepId: "s1", maxJumps: 0 } }, /maxJumps/],
    [{ type: "date_time", config: { timezone: "Mars/Base", mode: "date_range", from: "2026-01-01T00:00", to: "2026-01-02T00:00" } }, /time zone/],
    [{ type: "date_time", config: { timezone: "UTC", mode: "business_hours", hours: { mon: [{ from: "9:00", to: "17:00" }] } } }, /HH:mm/],
    [{ type: "date_time", config: { timezone: "UTC", mode: "business_hours", hours: { funday: [] } } }, /unknown day/],
    [{ type: "date_time", config: { timezone: "UTC", mode: "business_hours", hours: {} } }, /at least one day/],
    [{ type: "date_time", config: { timezone: "UTC", mode: "date_range", from: "2026-01-02T00:00", to: "2026-01-01T00:00" } }, /before/],
    [{ type: "date_time", config: { timezone: "UTC", mode: "always" } }, /mode/],
    [{ type: "http_request", config: { method: "TRACE", url: "https://x.io" } }, /method/],
    [{ type: "http_request", config: { method: "GET", url: "ftp://x.io" } }, /http/],
    [{ type: "http_request", config: { method: "GET", url: "https://x.io", headers: Array.from({ length: 11 }, () => ({ key: "a", value: "b" })) } }, /headers/],
    [{ type: "http_request", config: { method: "GET", url: "https://x.io", headers: [{ key: "Bad Header", value: "b" }] } }, /header name/],
    [{ type: "http_request", config: { method: "GET", url: "https://x.io", mappings: [{ path: "data.id", var: "x" }] } }, /start with \$/],
    [{ type: "http_request", config: { method: "GET", url: "https://x.io", saveStatusAs: "my status" } }, /variable name/],
    [{ type: "send_capi_event", config: { eventName: "AddToCart" } }, /eventName/],
    [{ type: "send_capi_event", config: { eventName: "Purchase" } }, /value is required/],
    [{ type: "ask_question", config: { text: "?", type: "date", timeoutMinutes: 5 } }, /type/],
    [{ type: "ask_question", config: { text: "?", type: "choice", options: Array.from({ length: 11 }, (_, i) => `o${i}`), timeoutMinutes: 5 } }, /at most 10/],
    [{ type: "ask_question", config: { text: "?", type: "choice", options: ["a".repeat(21), "b"], timeoutMinutes: 5 } }, /20 characters/],
    [{ type: "ask_question", config: { text: "?", type: "choice", options: ["only"], timeoutMinutes: 5 } }, /two/],
    [{ type: "ask_question", config: { text: "?", type: "text", timeoutMinutes: 10081 } }, /timeoutMinutes/],
    [{ type: "ask_question", config: { text: "?", type: "text", timeoutMinutes: 5, saveTo: { kind: "tag", key: "x" } } }, /saveTo.kind/],
    [{ type: "delay", config: { amount: 8, unit: "days" } }, /7 days/],
    [{ type: "delay", config: { amount: 1, unit: "weeks" } }, /delay.unit/],
    [{ type: "update_data", config: { operation: "update_contact_field", fields: [{ field: "bad key!", value: "x" }] } }, /field key/],
    [{ type: "update_data", config: { operation: "update_contact_field", fields: [] } }, /at least one/],
    [{ type: "branch", config: { branches: Array.from({ length: 10 }, (_, i) => ({ id: `b${i}`, label: "", match: "all", conditions: [{ category: "tag", operator: "exists" }] })) } }, /at most 9/],
    [{ type: "branch", config: { branches: [{ id: "b", label: "", match: "all", conditions: [] }] } }, /needs a condition/],
    [{ type: "branch", config: { branches: [{ id: "b", label: "", match: "all", conditions: [{ category: "tag", operator: "exists" }] }, { id: "b", label: "", match: "all", conditions: [{ category: "tag", operator: "exists" }] }] } }, /duplicated/],
  ])("rejects %j", (step, err) => no(step, err));

  it("keeps the legacy update_contact_field shape working", () => {
    ok({ type: "update_data", config: { operation: "update_contact_field", field: "lifecycle", value: "customer" } });
  });

  it("caps a workflow at 100 steps", () => {
    const steps: Record<string, unknown> = {};
    for (let i = 0; i <= MAX_STEPS; i++) steps[`s${i}`] = { id: `s${i}`, type: "open_conversation", config: {} };
    expect(() => validateStepGraph({ entry: "s0", steps }, { strict: false })).toThrow(/at most 100 steps/);
    delete steps[`s${MAX_STEPS}`];
    expect(() => validateStepGraph({ entry: "s0", steps }, { strict: false })).not.toThrow();
  });

  it("strict validation refuses edges and jumps to missing steps; drafts allow them", () => {
    const dangling = { entry: "s1", steps: { s1: { id: "s1", type: "date_time", config: { timezone: "UTC", mode: "date_range", from: "2026-01-01T00:00", to: "2026-01-02T00:00" }, onFailure: "gone" } } };
    expect(() => validateStepGraph(dangling)).toThrow(/missing step "gone"/);
    expect(() => validateStepGraph(dangling, { strict: false })).not.toThrow();
    const jump = { entry: "s1", steps: { s1: { id: "s1", type: "jump_to", config: { stepId: "nowhere", maxJumps: 3 } } } };
    expect(() => validateStepGraph(jump)).toThrow(/jumps to a missing step/);
    const badBranchEdge = {
      entry: "b",
      steps: { b: { id: "b", type: "branch", config: { branches: [{ id: "x", label: "X", match: "all", conditions: [{ category: "tag", operator: "exists" }] }] }, branchNext: { x: "nope" } } },
    };
    expect(() => validateStepGraph(badBranchEdge)).toThrow(/missing step "nope"/);
  });

  it("rejects non-string typed edges", () => {
    no({ type: "open_conversation", config: {}, onFailure: 3 }, /onFailure/);
    no({ type: "open_conversation", config: {}, failureBranch: "yes" }, /failureBranch/);
    no({ type: "branch", config: { branches: [] }, branchNext: [] }, /branchNext/, false);
  });
});

describe("edges and failure lanes", () => {
  it("lists every lane of a step", () => {
    const ask = { id: "a", type: "ask_question", config: {}, next: "n", onFailure: "f", onTimeout: "t" } as unknown as Step;
    expect(edgesOf(ask)).toEqual([
      { lane: "next", to: "n" },
      { lane: "failure", to: "f" },
      { lane: "timeout", to: "t" },
    ]);
    const br = { id: "b", type: "branch", config: { branches: [{ id: "x" }, { id: "y" }] }, branchNext: { x: "1" }, elseNext: "e" } as unknown as Step;
    expect(edgesOf(br)).toEqual([
      { lane: "branch:x", to: "1" },
      { lane: "branch:y", to: undefined },
      { lane: "else", to: "e" },
    ]);
    const send = { id: "s", type: "send_whatsapp", config: {}, next: "n" } as unknown as Step;
    expect(edgesOf(send)).toEqual([{ lane: "next", to: "n" }]);
    expect(edgesOf({ ...send, failureBranch: true, onFailure: "f" } as Step)).toEqual([
      { lane: "next", to: "n" },
      { lane: "failure", to: "f" },
    ]);
  });

  it("failure lanes: always on date_time/http/ask, opt-in on action steps, never on delay", () => {
    expect(hasFailureLane({ type: "date_time" } as Step)).toBe(true);
    expect(hasFailureLane({ type: "send_whatsapp" } as Step)).toBe(false);
    expect(hasFailureLane({ type: "send_whatsapp", failureBranch: true } as Step)).toBe(true);
    expect(hasFailureLane({ type: "delay", failureBranch: true } as Step)).toBe(false);
  });

  it("delay durations include seconds", () => {
    expect(delayMs({ amount: 30, unit: "seconds" })).toBe(30_000);
    expect(delayMs({ amount: 7, unit: "days" })).toBe(7 * 86_400_000);
  });
});
