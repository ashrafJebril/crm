import { MAX_STEP_EXECUTIONS, WorkflowRunnerService } from "./workflow-runner.service";

describe("WorkflowRunnerService — parity engine", () => {
  let prisma: any;
  let sendWhatsapp: { execute: jest.Mock };
  let askAgent: { execute: jest.Mock };
  let updateData: { execute: jest.Mock };
  let sendTemplate: { execute: jest.Mock };
  let isLocked: jest.Mock;
  let parity: Record<string, jest.Mock>;
  let http: { execute: jest.Mock };
  let facts: { load: jest.Mock };
  let events: { record: jest.Mock };
  let sender: { sendText: jest.Mock };
  let runner: WorkflowRunnerService;

  const run = (steps: Record<string, any>, over: Record<string, unknown> = {}) => ({
    id: "run1",
    workspaceId: "ws1",
    workflowId: "wf1",
    status: "running",
    contactId: "c1",
    conversationId: "v1",
    isTest: false,
    startedAt: new Date(),
    context: { trigger: { contact: { id: "c1", name: "Sara" }, conversation: { id: "v1" } }, steps: {} },
    cursor: { stepId: Object.keys(steps)[0] ?? null },
    result: {},
    stepsSnapshot: { entry: Object.keys(steps)[0] ?? null, steps },
    ...over,
  });
  const S = (id: string, type: string, config: unknown = {}, edges: Record<string, unknown> = {}) => ({ id, type, config, ...edges });
  const last = () => prisma.workflowRun.update.mock.calls.at(-1)[0].data;
  const load = (r: unknown) => prisma.workflowRun.findUniqueOrThrow.mockResolvedValue(r);

  beforeEach(() => {
    isLocked = jest.fn().mockResolvedValue(false);
    prisma = {
      workflowRun: { findUniqueOrThrow: jest.fn(), update: jest.fn().mockResolvedValue({}) },
      workflow: { findUnique: jest.fn().mockResolvedValue({ name: "Welcome", status: "active", systemKey: null }) },
      contact: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    sendWhatsapp = { execute: jest.fn().mockResolvedValue({ ok: true, id: "m1" }) };
    askAgent = { execute: jest.fn().mockResolvedValue({ answer: "yes" }) };
    updateData = { execute: jest.fn().mockResolvedValue({ ok: true }) };
    sendTemplate = { execute: jest.fn().mockResolvedValue({ ok: true }) };
    parity = {
      assign: jest.fn().mockResolvedValue({ output: { assigned: true } }),
      openConversation: jest.fn().mockResolvedValue({ output: { ok: true } }),
      closeConversation: jest.fn().mockResolvedValue({ output: { ok: true } }),
      addComment: jest.fn().mockResolvedValue({ output: { ok: true } }),
      triggerWorkflow: jest.fn().mockResolvedValue({ output: { ok: true } }),
      updateLifecycle: jest.fn().mockResolvedValue({ output: { changed: true } }),
      sendCapiEvent: jest.fn().mockResolvedValue({ output: { ok: true } }),
      createOrder: jest.fn().mockResolvedValue({ output: { ok: true }, vars: { order_id: "ORD-1" } }),
      conversationFor: jest.fn().mockResolvedValue("v1"),
    };
    http = { execute: jest.fn().mockResolvedValue({ output: { ok: true, status: 200 }, vars: { remote: "r1" } }) };
    facts = { load: jest.fn() };
    events = { record: jest.fn().mockResolvedValue({ id: "e1" }) };
    sender = { sendText: jest.fn().mockResolvedValue({ ok: true, id: "q1" }) };
    runner = new WorkflowRunnerService(
      prisma,
      sendWhatsapp as never,
      askAgent as never,
      updateData as never,
      { isLocked } as never,
      sendTemplate as never,
      undefined,
      parity as never,
      http as never,
      facts as never,
      events as never,
      sender as never,
    );
  });

  describe("failure lanes", () => {
    it("a send with failureBranch takes onFailure instead of failing the run", async () => {
      sendWhatsapp.execute.mockRejectedValue(new Error("window closed"));
      load(run({ s1: S("s1", "send_whatsapp", { message: "hi" }, { failureBranch: true, onFailure: "f1", next: "n1" }), f1: S("f1", "add_comment", { text: "failed" }), n1: S("n1", "open_conversation") }));
      await runner.run("run1");
      expect(parity.addComment).toHaveBeenCalled();
      expect(parity.openConversation).not.toHaveBeenCalled();
      expect(last()).toMatchObject({ status: "completed", endReason: "completed" });
      expect(last().result.s1).toEqual({ ok: false, error: "window closed" });
    });

    it("without failureBranch the run fails, and the failing step is recorded for the stats", async () => {
      sendWhatsapp.execute.mockRejectedValue(new Error("window closed"));
      load(run({ s1: S("s1", "send_whatsapp", { message: "hi" }, { onFailure: "f1" }), f1: S("f1", "add_comment", { text: "x" }) }));
      await runner.run("run1");
      expect(parity.addComment).not.toHaveBeenCalled();
      expect(last()).toMatchObject({ status: "failed", endReason: "failed", error: "window closed" });
      expect(last().result.s1).toEqual({ ok: false, error: "window closed" });
    });

    it("an empty failure lane ends the run (completed, endReason failure_branch)", async () => {
      http.execute.mockResolvedValue({ output: { ok: false, status: 500 }, failed: true, vars: { code: 500 } });
      load(run({ h: S("h", "http_request", { method: "GET", url: "https://x.io" }, { next: "n" }), n: S("n", "open_conversation") }));
      await runner.run("run1");
      expect(parity.openConversation).not.toHaveBeenCalled();
      expect(last()).toMatchObject({ status: "completed", endReason: "failure_branch" });
      expect(last().context.vars).toEqual({ code: 500 });
    });

    it("an outcome marked failed on a step without a failure lane just continues", async () => {
      parity.assign.mockResolvedValue({ output: { assigned: false }, failed: true });
      load(run({ a: S("a", "assign", { target: "team", teamId: "t" }, { next: "n", onFailure: "f" }), n: S("n", "open_conversation"), f: S("f", "add_comment", { text: "x" }) }));
      await runner.run("run1");
      expect(parity.openConversation).toHaveBeenCalled();
      expect(parity.addComment).not.toHaveBeenCalled();
    });

    it("http_request: success merges mapped variables for later steps", async () => {
      load(run({ h: S("h", "http_request", { method: "GET", url: "https://x.io" }, { next: "c" }), c: S("c", "add_comment", { text: "{{vars.remote}}" }) }));
      await runner.run("run1");
      expect(parity.addComment.mock.calls[0][0].context.vars).toEqual({ remote: "r1" });
      expect(last()).toMatchObject({ status: "completed" });
    });

    it("a step whose service is missing fails the run with a clear error", async () => {
      runner = new WorkflowRunnerService(prisma, sendWhatsapp as never, askAgent as never, updateData as never, { isLocked } as never, sendTemplate as never);
      load(run({ a: S("a", "assign", { target: "ai" }) }));
      await runner.run("run1");
      expect(last()).toMatchObject({ status: "failed", error: "This step is not available" });
    });
  });

  describe("date_time lanes", () => {
    it("inside the range → next", async () => {
      load(run({ d: S("d", "date_time", { timezone: "UTC", mode: "date_range", from: "2000-01-01T00:00", to: "2100-01-01T00:00" }, { next: "n", onFailure: "f" }), n: S("n", "open_conversation"), f: S("f", "add_comment") }));
      await runner.run("run1");
      expect(parity.openConversation).toHaveBeenCalled();
      expect(parity.addComment).not.toHaveBeenCalled();
      expect(last().result.d).toMatchObject({ inside: true });
    });
    it("outside → onFailure", async () => {
      load(run({ d: S("d", "date_time", { timezone: "UTC", mode: "date_range", from: "2000-01-01T00:00", to: "2000-01-02T00:00" }, { next: "n", onFailure: "f" }), n: S("n", "open_conversation"), f: S("f", "add_comment") }));
      await runner.run("run1");
      expect(parity.addComment).toHaveBeenCalled();
      expect(parity.openConversation).not.toHaveBeenCalled();
    });
  });

  describe("branch", () => {
    const branchStep = S(
      "b",
      "branch",
      {
        branches: [
          { id: "vip", label: "VIP", match: "all", conditions: [{ category: "tag", operator: "has_any", value: ["vip"] }] },
          { id: "lead", label: "Lead", match: "all", conditions: [{ category: "lifecycle", operator: "equals", value: "lead" }] },
        ],
      },
      { branchNext: { vip: "v", lead: "l" }, elseNext: "e" },
    );
    const steps = { b: branchStep, v: S("v", "assign", { target: "ai" }), l: S("l", "open_conversation"), e: S("e", "add_comment") };
    const facts0 = (tags: string[], lifecycle: string | null) => ({ context: {}, contact: { fields: {}, tags, lifecycle }, conversation: null, lastChannel: null, now: new Date() });

    it("takes the first matching branch, reading live facts", async () => {
      facts.load.mockResolvedValue(facts0(["vip"], "lead"));
      load(run(steps));
      await runner.run("run1");
      expect(facts.load).toHaveBeenCalledWith("ws1", { contactId: "c1", conversationId: "v1" }, expect.anything(), expect.arrayContaining([expect.objectContaining({ category: "tag" })]));
      expect(parity.assign).toHaveBeenCalled();
      expect(parity.openConversation).not.toHaveBeenCalled();
      expect(last().result.b).toEqual({ branch: "vip", label: "VIP" });
    });
    it("second branch / else", async () => {
      facts.load.mockResolvedValue(facts0([], "lead"));
      load(run(steps));
      await runner.run("run1");
      expect(parity.openConversation).toHaveBeenCalled();
      facts.load.mockResolvedValue(facts0([], "customer"));
      load(run(steps));
      await runner.run("run1");
      expect(parity.addComment).toHaveBeenCalled();
      expect(last().result.b).toEqual({ branch: "else", label: null });
    });
  });

  describe("jump_to", () => {
    it("jumps back up to maxJumps times, then continues to next (counter reset)", async () => {
      load(
        run({
          x: S("x", "open_conversation", {}, { next: "j" }),
          j: S("j", "jump_to", { stepId: "x", maxJumps: 2 }, { next: "end" }),
          end: S("end", "add_comment", { text: "done" }),
        }),
      );
      await runner.run("run1");
      expect(parity.openConversation).toHaveBeenCalledTimes(3);
      expect(parity.addComment).toHaveBeenCalledTimes(1);
      expect(last().result.j).toEqual({ jumped: false, count: 2, limitReached: true });
      expect(last().context.meta.jumps.j).toBe(0);
    });

    it("jump counters survive a park (they live in the run context)", async () => {
      load(
        run(
          { x: S("x", "open_conversation", {}, { next: "j" }), j: S("j", "jump_to", { stepId: "x", maxJumps: 2 }) },
          { cursor: { stepId: "j" }, context: { trigger: {}, steps: {}, meta: { jumps: { j: 2 } } } },
        ),
      );
      await runner.run("run1");
      expect(parity.openConversation).not.toHaveBeenCalled();
      expect(last()).toMatchObject({ status: "completed" });
    });

    it("loop protection fails a run that never waits", async () => {
      load(
        run({
          x: S("x", "open_conversation", {}, { next: "a" }),
          a: S("a", "jump_to", { stepId: "x", maxJumps: 1 }, { next: "b" }),
          b: S("b", "jump_to", { stepId: "a", maxJumps: 1 }, { next: "a" }),
        }),
      );
      await runner.run("run1");
      expect(last()).toMatchObject({ status: "failed" });
      expect(last().error).toMatch(new RegExp(`more than ${MAX_STEP_EXECUTIONS}`));
    });
  });

  describe("run lifetime and cancellation", () => {
    it("a run older than 7 days ends with lifetime_cap and runs nothing", async () => {
      load(run({ s: S("s", "open_conversation") }, { startedAt: new Date(Date.now() - 8 * 86_400_000) }));
      await runner.run("run1");
      expect(parity.openConversation).not.toHaveBeenCalled();
      expect(last()).toMatchObject({ status: "cancelled", endReason: "lifetime_cap" });
    });
    it("a cancelled (stopped) run is never resumed", async () => {
      load(run({ s: S("s", "open_conversation") }, { status: "cancelled" }));
      await runner.run("run1");
      expect(parity.openConversation).not.toHaveBeenCalled();
      expect(prisma.workflowRun.update).not.toHaveBeenCalled();
    });
    it("a waiting run of a workflow stopped meanwhile ends (endReason stopped)", async () => {
      prisma.workflow.findUnique.mockResolvedValue({ name: "W", status: "stopped", systemKey: null });
      load(run({ s: S("s", "open_conversation") }, { result: { d1: { waitUntil: "x" } } }));
      await runner.run("run1");
      expect(parity.openConversation).not.toHaveBeenCalled();
      expect(last()).toMatchObject({ status: "cancelled", endReason: "stopped" });
    });
    it("…and of an unpublished one (endReason deactivated); test runs of drafts still run", async () => {
      prisma.workflow.findUnique.mockResolvedValue({ name: "W", status: "draft", systemKey: null });
      load(run({ s: S("s", "open_conversation") }, { result: { d1: {} } }));
      await runner.run("run1");
      expect(last()).toMatchObject({ endReason: "deactivated" });
      load(run({ s: S("s", "open_conversation") }, { result: { d1: {} }, isTest: true }));
      await runner.run("run1");
      expect(parity.openConversation).toHaveBeenCalled();
    });
  });

  describe("timeline events", () => {
    it("records workflow_ended with the end reason on the run's conversation", async () => {
      load(run({ s: S("s", "open_conversation") }));
      await runner.run("run1");
      expect(events.record).toHaveBeenCalledWith({
        workspaceId: "ws1",
        conversationId: "v1",
        contactId: "c1",
        type: "workflow_ended",
        actor: { type: "workflow", id: "wf1" },
        data: { workflowId: "wf1", workflowName: "Welcome", endReason: "completed" },
      });
    });
    it("records nothing while the run only parks, nor for test runs", async () => {
      load(run({ d: S("d", "delay", { amount: 30, unit: "seconds" }) }));
      await runner.run("run1");
      load(run({ s: S("s", "open_conversation") }, { isTest: true }));
      await runner.run("run1");
      expect(events.record).not.toHaveBeenCalled();
    });
  });

  describe("delay", () => {
    it("supports seconds and records when the run resumes", async () => {
      const before = Date.now();
      load(run({ d: S("d", "delay", { amount: 30, unit: "seconds" }, { next: "n" }), n: S("n", "open_conversation") }));
      await runner.run("run1");
      const data = last();
      expect(data.status).toBe("waiting");
      expect(data.cursor).toEqual({ stepId: "n" });
      expect(data.resumeAt.getTime() - before).toBeGreaterThanOrEqual(30_000);
      expect(data.resumeAt.getTime() - before).toBeLessThan(31_000);
      expect(data.result.d.waitUntil).toBe(data.resumeAt.toISOString());
    });
  });

  describe("ask_question", () => {
    const ask = (edges: Record<string, unknown> = {}, config: Record<string, unknown> = {}) =>
      S("q", "ask_question", { text: "Hi {{trigger.contact.name}}, pick", type: "choice", options: ["Yes", "No"], saveTo: { kind: "var", key: "answer" }, timeoutMinutes: 60, ...config }, edges);

    it("sends the question on the conversation's channel and parks waiting for a reply", async () => {
      const before = Date.now();
      load(run({ q: ask({ next: "n" }), n: S("n", "add_comment") }, { conversationId: null }));
      await runner.run("run1");
      expect(sender.sendText).toHaveBeenCalledWith("ws1", "v1", "Hi Sara, pick\n\n1. Yes\n2. No");
      const data = last();
      expect(data.status).toBe("waiting");
      expect(data.conversationId).toBe("v1");
      expect(data.cursor).toMatchObject({ stepId: "q", awaiting: "reply" });
      expect(data.resumeAt.getTime() - before).toBeGreaterThanOrEqual(60 * 60_000);
      expect(parity.addComment).not.toHaveBeenCalled();
    });

    it("a valid reply is saved to a variable and the run continues on next", async () => {
      load(run({ q: ask({ next: "n", onFailure: "f" }), n: S("n", "add_comment", { text: "{{vars.answer}}" }), f: S("f", "open_conversation") }, { status: "running", cursor: { stepId: "q", awaiting: "reply" } }));
      await runner.run("run1", { reply: { text: "2" } });
      expect(parity.addComment.mock.calls[0][0].context.vars).toEqual({ answer: "No" });
      expect(last().result.q).toEqual({ valid: true, answer: "No" });
      expect(last()).toMatchObject({ status: "completed" });
      expect(sender.sendText).not.toHaveBeenCalled();
    });

    it("a reply saved to a contact field goes through the field update (as the workflow)", async () => {
      load(run({ q: ask({}, { type: "email", options: undefined, saveTo: { kind: "field", key: "email" } }) }, { cursor: { stepId: "q", awaiting: "reply" } }));
      await runner.run("run1", { reply: { text: "Sara@X.io" } });
      expect(updateData.execute).toHaveBeenCalledWith(
        "ws1",
        { operation: "update_contact_field", fields: [{ field: "email", value: "sara@x.io" }] },
        expect.anything(),
        { workflowId: "wf1", contactId: "c1", conversationId: "v1" },
      );
    });

    it("an invalid reply takes onFailure", async () => {
      load(run({ q: ask({ next: "n", onFailure: "f" }), n: S("n", "add_comment"), f: S("f", "open_conversation") }, { cursor: { stepId: "q", awaiting: "reply" } }));
      await runner.run("run1", { reply: { text: "maybe" } });
      expect(parity.openConversation).toHaveBeenCalled();
      expect(last().result.q).toEqual({ valid: false, answer: "maybe", reason: "not_an_option" });
    });

    it("the timeout (resumed without a reply) takes onTimeout; an empty timeout lane ends with endReason timeout", async () => {
      load(run({ q: ask({ next: "n", onTimeout: "t" }), n: S("n", "add_comment"), t: S("t", "open_conversation") }, { cursor: { stepId: "q", awaiting: "reply" } }));
      await runner.run("run1");
      expect(parity.openConversation).toHaveBeenCalled();
      expect(last().result.q).toEqual({ timedOut: true });
      load(run({ q: ask({ next: "n" }), n: S("n", "add_comment") }, { cursor: { stepId: "q", awaiting: "reply" } }));
      await runner.run("run1");
      expect(last()).toMatchObject({ status: "completed", endReason: "timeout" });
    });

    it("no conversation → failure lane", async () => {
      parity.conversationFor.mockResolvedValue(null);
      load(run({ q: ask({ onFailure: "f" }), f: S("f", "add_comment") }, { conversationId: null, context: { trigger: { contact: { id: "c1" } }, steps: {} } }));
      await runner.run("run1");
      expect(sender.sendText).not.toHaveBeenCalled();
      expect(parity.addComment).toHaveBeenCalled();
    });

    it("a payment-locked workspace parks the question unsent", async () => {
      isLocked.mockResolvedValue(true);
      load(run({ q: ask() }));
      await runner.run("run1");
      expect(sender.sendText).not.toHaveBeenCalled();
      expect(last()).toMatchObject({ status: "waiting", cursor: { stepId: "q" } });
    });
  });

  it("dispatches each parity action step to its executor with the run", async () => {
    load(
      run({
        a: S("a", "assign", { target: "ai" }, { next: "b" }),
        b: S("b", "close_conversation", { categoryName: "Won" }, { next: "c" }),
        c: S("c", "update_lifecycle", { key: "customer" }, { next: "d" }),
        d: S("d", "send_capi_event", { eventName: "Lead" }, { next: "e" }),
        e: S("e", "create_order", { value: "5" }, { next: "f" }),
        f: S("f", "trigger_workflow", { workflowId: "wf2" }, { next: "g" }),
        g: S("g", "update_data", { operation: "add_tag", tag: "x" }),
      }),
    );
    await runner.run("run1");
    for (const k of ["assign", "closeConversation", "updateLifecycle", "sendCapiEvent", "createOrder", "triggerWorkflow"]) {
      expect(parity[k]).toHaveBeenCalledWith(expect.objectContaining({ id: "run1", workflowId: "wf1", contactId: "c1", conversationId: "v1" }), expect.anything());
    }
    expect(updateData.execute).toHaveBeenCalledWith("ws1", { operation: "add_tag", tag: "x" }, expect.anything(), { workflowId: "wf1", contactId: "c1", conversationId: "v1" });
    expect(last().context.vars).toEqual({ order_id: "ORD-1" });
    expect(last()).toMatchObject({ status: "completed", endReason: "completed" });
  });
});
