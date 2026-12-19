import { WorkflowDispatchService } from "./workflow-dispatch.service";

describe("WorkflowDispatchService — parity", () => {
  let prisma: any;
  let runner: { run: jest.Mock };
  let isLocked: jest.Mock;
  let events: { record: jest.Mock };
  let facts: { load: jest.Mock };
  let lifecycle: { isBlocked: jest.Mock };
  let svc: WorkflowDispatchService;

  const STEPS = { entry: "s1", steps: { s1: { id: "s1", type: "delay", config: { amount: 1, unit: "hours" } }, s2: { id: "s2", type: "add_comment", config: { text: "x" } } } };
  const wf = (over: Record<string, unknown> = {}) => ({
    id: "wf1",
    workspaceId: "ws1",
    name: "Welcome",
    triggerType: "conversation_opened",
    triggerConfig: {},
    settings: {},
    systemKey: null,
    steps: STEPS,
    ...over,
  });
  const created = () => prisma.workflowRun.create.mock.calls.map((c: any[]) => c[0].data);

  beforeEach(() => {
    prisma = {
      workflow: { findMany: jest.fn().mockResolvedValue([wf()]) },
      workflowRun: {
        create: jest.fn().mockResolvedValue({ id: "run1" }),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
      },
      contact: { findFirst: jest.fn().mockResolvedValue(null) },
      conversation: { findFirst: jest.fn().mockResolvedValue(null) },
      lifecycleDelivery: { createMany: jest.fn().mockResolvedValue({ count: 1 }), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    runner = { run: jest.fn().mockResolvedValue(undefined) };
    isLocked = jest.fn().mockResolvedValue(false);
    events = { record: jest.fn().mockResolvedValue({ id: "e1" }) };
    facts = { load: jest.fn() };
    lifecycle = { isBlocked: jest.fn().mockResolvedValue(false) };
    svc = new WorkflowDispatchService(prisma, runner as never, { isLocked } as never, facts as never, events as never, lifecycle as never);
  });

  describe("run subjects", () => {
    it.each([
      ["contact + conversation", { contact: { id: "c1" }, conversation: { id: "v1" } }, "c1", "v1"],
      ["conversation.contactId", { conversation: { id: "v1", contactId: "c2" } }, "c2", "v1"],
      ["ticket", { ticket: { id: "t", contactId: "c3", conversationId: "v3" } }, "c3", "v3"],
      ["order", { order: { id: "o", contactId: "c4", conversationId: "v4" } }, "c4", "v4"],
    ])("stores the contact and conversation derived from the payload (%s)", async (_l, payload, c, v) => {
      await svc.startTriggeredRun(wf(), payload as Record<string, unknown>);
      expect(created()[0]).toMatchObject({ contactId: c, conversationId: v });
    });

    it("a payload without a contact stores none and skips the contact gates", async () => {
      await svc.startTriggeredRun(wf(), { foo: 1 });
      expect(created()[0].contactId).toBeUndefined();
      expect(lifecycle.isBlocked).not.toHaveBeenCalled();
      expect(prisma.workflowRun.findFirst).not.toHaveBeenCalled();
    });
  });

  it("records workflow_started on the conversation timeline, then runs", async () => {
    await svc.startTriggeredRun(wf(), { contact: { id: "c1" }, conversation: { id: "v1" } });
    expect(events.record).toHaveBeenCalledWith({
      workspaceId: "ws1",
      conversationId: "v1",
      contactId: "c1",
      type: "workflow_started",
      actor: { type: "workflow", id: "wf1" },
      data: { workflowId: "wf1", workflowName: "Welcome" },
    });
    expect(runner.run).toHaveBeenCalledWith("run1");
  });

  it("test runs record no timeline event", async () => {
    await svc.startRun(wf(), { contact: { id: "c1" }, conversation: { id: "v1" } }, true);
    expect(events.record).not.toHaveBeenCalled();
  });

  describe("contact gates", () => {
    const payload = { contact: { id: "c1" } };

    it("no re-entry while the contact is inside the workflow", async () => {
      prisma.workflowRun.findFirst.mockResolvedValueOnce({ id: "old" });
      expect(await svc.startTriggeredRun(wf(), payload)).toBeNull();
      expect(prisma.workflowRun.findFirst).toHaveBeenCalledWith({
        where: { workflowId: "wf1", contactId: "c1", isTest: false, status: { in: ["running", "waiting"] } },
        select: { id: true },
      });
      expect(prisma.workflowRun.create).not.toHaveBeenCalled();
    });

    it("re-entry is allowed once the earlier run ended", async () => {
      expect(await svc.startTriggeredRun(wf(), payload)).toEqual({ id: "run1" });
    });

    it("oncePerContact: any earlier run blocks entry", async () => {
      prisma.workflowRun.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "done" });
      expect(await svc.startTriggeredRun(wf({ settings: { oncePerContact: true } }), payload)).toBeNull();
      expect(prisma.workflowRun.findFirst).toHaveBeenLastCalledWith({ where: { workflowId: "wf1", contactId: "c1", isTest: false }, select: { id: true } });
      expect(await svc.gate(wf({ settings: { oncePerContact: true } }), { contactId: "c1", conversationId: null })).toBeNull();
    });

    it("a blocked contact never enters (lifecycle service)", async () => {
      lifecycle.isBlocked.mockResolvedValue(true);
      expect(await svc.startTriggeredRun(wf(), payload)).toBeNull();
      expect(lifecycle.isBlocked).toHaveBeenCalledWith("ws1", "c1");
      expect(prisma.workflowRun.create).not.toHaveBeenCalled();
    });

    it("without the lifecycle service, blockedAt is read directly", async () => {
      svc = new WorkflowDispatchService(prisma, runner as never, { isLocked } as never);
      prisma.contact.findFirst.mockResolvedValue({ blockedAt: new Date() });
      expect(await svc.startTriggeredRun(wf(), payload)).toBeNull();
      prisma.contact.findFirst.mockResolvedValue({ blockedAt: null });
      expect(await svc.startTriggeredRun(wf(), payload)).toEqual({ id: "run1" });
    });

    it("a failing block lookup does not stop the workflow", async () => {
      lifecycle.isBlocked.mockRejectedValue(new Error("db"));
      expect(await svc.startTriggeredRun(wf(), payload)).toEqual({ id: "run1" });
    });

    it("system workflows skip the re-entry gate (they keep the occurrence claim) but not the block", async () => {
      prisma.workflowRun.findFirst.mockResolvedValue({ id: "old" });
      const sys = wf({ systemKey: "appointment_reminder" });
      expect(await svc.startTriggeredRun(sys, payload)).toEqual({ id: "run1" });
      lifecycle.isBlocked.mockResolvedValue(true);
      expect(await svc.startTriggeredRun(sys, payload)).toBeNull();
    });
  });

  describe("trigger matching in handleTrigger", () => {
    it("only workflows whose trigger config matches start", async () => {
      prisma.workflow.findMany.mockResolvedValue([
        wf({ id: "a", triggerType: "conversation_opened", triggerConfig: { sources: ["contact"] } }),
        wf({ id: "b", triggerType: "conversation_opened", triggerConfig: { sources: ["user"] } }),
      ]);
      prisma.workflowRun.create.mockImplementation(({ data }: any) => Promise.resolve({ id: `run_${data.workflowId}` }));
      await svc.handleTrigger({ workspaceId: "ws1", triggerType: "conversation_opened", payload: { contact: { id: "c1" }, source: "contact" } });
      expect(created().map((d: any) => d.workflowId)).toEqual(["a"]);
    });

    it("manual workflows are never started by the manual event of another workflow", async () => {
      prisma.workflow.findMany.mockResolvedValue([wf({ id: "m1", triggerType: "manual" }), wf({ id: "m2", triggerType: "manual" })]);
      await svc.handleTrigger({ workspaceId: "ws1", triggerType: "manual", payload: { workflowId: "m2", contact: { id: "c1" } } });
      expect(created().map((d: any) => d.workflowId)).toEqual(["m2"]);
    });

    it("tolerates message_received with no matching workflows", async () => {
      prisma.workflow.findMany.mockResolvedValue([]);
      await expect(
        svc.handleTrigger({ workspaceId: "ws1", triggerType: "message_received", payload: { contact: { id: "c1" }, conversation: { id: "v1" }, message: { id: "m", body: "hi" } } }),
      ).resolves.toBeUndefined();
    });

    it("one workflow throwing does not block the next", async () => {
      prisma.workflow.findMany.mockResolvedValue([wf({ id: "a" }), wf({ id: "b" })]);
      prisma.workflowRun.create.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ id: "run_b" });
      await svc.handleTrigger({ workspaceId: "ws1", triggerType: "conversation_opened", payload: { contact: { id: "c1" } } });
      expect(prisma.workflowRun.create).toHaveBeenCalledTimes(2);
      expect(runner.run).toHaveBeenCalledWith("run_b");
    });
  });

  describe("exit conditions", () => {
    const exitSettings = { exitConditions: { match: "any", conditions: [{ category: "tag", operator: "has_any", value: ["stop"] }] } };

    beforeEach(() => {
      prisma.workflow.findMany.mockImplementation(({ where }: any) =>
        where.id ? Promise.resolve([{ id: "wfX", settings: exitSettings }]) : Promise.resolve([]),
      );
      prisma.workflowRun.findMany.mockImplementation(({ where }: any) =>
        where.contactId || where.id === "r9" ? Promise.resolve([{ id: "r9", workspaceId: "ws1", workflowId: "wfX", conversationId: "v1", contactId: "c1", isTest: false, context: {} }]) : Promise.resolve([]),
      );
    });

    it("cancel the contact's active run when they hold (endReason exit_condition)", async () => {
      facts.load.mockResolvedValue({ context: {}, contact: { fields: {}, tags: ["stop"], lifecycle: null }, conversation: null, lastChannel: null, now: new Date() });
      await svc.handleTrigger({ workspaceId: "ws1", triggerType: "contact_tag_updated", payload: { contact: { id: "c1" } } });
      expect(prisma.workflowRun.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { workspaceId: "ws1", contactId: "c1", isTest: false, status: { in: ["running", "waiting"] } } }),
      );
      expect(prisma.workflow.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ["wfX"] }, systemKey: null } }));
      expect(prisma.workflowRun.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ id: "r9" }), data: expect.objectContaining({ status: "cancelled", endReason: "exit_condition" }) }),
      );
    });

    it("leave it alone when they don't", async () => {
      facts.load.mockResolvedValue({ context: {}, contact: { fields: {}, tags: [], lifecycle: null }, conversation: null, lastChannel: null, now: new Date() });
      await svc.handleTrigger({ workspaceId: "ws1", triggerType: "contact_tag_updated", payload: { contact: { id: "c1" } } });
      expect(prisma.workflowRun.updateMany).not.toHaveBeenCalled();
    });
  });

  describe("ask_question replies", () => {
    const reply = { workspaceId: "ws1", triggerType: "message_received", payload: { contact: { id: "c1" }, conversation: { id: "v1" }, message: { id: "m7", body: "2" } } };

    it("claim the parked run and resume it with the reply", async () => {
      prisma.workflowRun.findMany.mockImplementation(({ where }: any) =>
        where.conversationId
          ? Promise.resolve([
              { id: "rq", cursor: { stepId: "q", awaiting: "reply" } },
              { id: "rd", cursor: { stepId: "d" } },
            ])
          : Promise.resolve([]),
      );
      prisma.workflow.findMany.mockResolvedValue([]);
      await svc.handleTrigger(reply);
      expect(prisma.workflowRun.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.workflowRun.updateMany).toHaveBeenCalledWith({ where: { id: "rq", status: "waiting" }, data: { status: "running" } });
      expect(runner.run).toHaveBeenCalledWith("rq", { reply: { text: "2", messageId: "m7" } });
      expect(runner.run).not.toHaveBeenCalledWith("rd", expect.anything());
    });

    it("a run already claimed (e.g. by the poller's timeout) is not resumed twice", async () => {
      prisma.workflowRun.findMany.mockImplementation(({ where }: any) =>
        where.conversationId ? Promise.resolve([{ id: "rq", cursor: { stepId: "q", awaiting: "reply" } }]) : Promise.resolve([]),
      );
      prisma.workflowRun.updateMany.mockResolvedValue({ count: 0 });
      prisma.workflow.findMany.mockResolvedValue([]);
      await svc.handleTrigger(reply);
      expect(runner.run).not.toHaveBeenCalled();
    });
  });

  describe("startManualRun", () => {
    it("builds the manual payload and starts at the requested step", async () => {
      prisma.contact.findFirst.mockResolvedValue({ id: "c1", name: "Sara", phone: null, email: null, lifecycle: null });
      prisma.conversation.findFirst.mockResolvedValue({ id: "v1", channel: "whatsapp" });
      await svc.startManualRun(wf({ triggerType: "manual" }), { contactId: "c1", conversationId: "v1", stepId: "s2", triggeredBy: { type: "user", id: "u1" } });
      const d = created()[0];
      expect(d.cursor).toEqual({ stepId: "s2" });
      expect(d.context.trigger).toEqual({
        workflowId: "wf1",
        contact: { id: "c1", name: "Sara", phone: null, email: null, lifecycle: null },
        conversation: { id: "v1", channel: "whatsapp" },
        triggeredBy: { type: "user", id: "u1" },
        depth: 0,
      });
      expect(d).toMatchObject({ contactId: "c1", conversationId: "v1" });
    });

    it("an unknown start step falls back to the entry", async () => {
      prisma.contact.findFirst.mockResolvedValue({ id: "c1" });
      await svc.startManualRun(wf(), { contactId: "c1", stepId: "nope", triggeredBy: { type: "api", id: null } });
      expect(created()[0].cursor).toEqual({ stepId: "s1" });
    });

    it("rejects an unknown contact", async () => {
      await expect(svc.startManualRun(wf(), { contactId: "zz", triggeredBy: { type: "api", id: null } })).rejects.toThrow("Contact not found");
    });

    it("keeps the contact gates (no re-entry)", async () => {
      prisma.contact.findFirst.mockResolvedValue({ id: "c1" });
      prisma.workflowRun.findFirst.mockResolvedValue({ id: "old" });
      expect(await svc.startManualRun(wf(), { contactId: "c1", triggeredBy: { type: "api", id: null } })).toBeNull();
    });
  });

  describe("startWebhookRun", () => {
    const hook = (cfg: Record<string, unknown>) => wf({ triggerType: "webhook", triggerConfig: cfg });

    it("maps variables and keeps the body as the trigger without a lookup", async () => {
      await svc.startWebhookRun(hook({ variables: [{ path: "order.total", var: "total" }] }), { order: { total: 42 } });
      expect(created()[0].context).toEqual({ trigger: { order: { total: 42 } }, steps: {}, vars: { total: 42 } });
      expect(prisma.contact.findFirst).not.toHaveBeenCalled();
    });

    it("finds the contact by email (case-insensitive) and runs for them", async () => {
      prisma.contact.findFirst.mockResolvedValue({ id: "c1", name: "Sara" });
      await svc.startWebhookRun(hook({ identifier: { type: "email", path: "customer.email" } }), { customer: { email: " Sara@X.io " } });
      expect(prisma.contact.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { workspaceId: "ws1", email: { equals: "Sara@X.io", mode: "insensitive" } } }),
      );
      expect(created()[0]).toMatchObject({ contactId: "c1" });
      expect(created()[0].context.trigger.contact).toEqual({ id: "c1", name: "Sara" });
    });

    it("finds by phone in its usual spellings", async () => {
      prisma.contact.findFirst.mockResolvedValue({ id: "c1" });
      await svc.startWebhookRun(hook({ identifier: { type: "phone", path: "phone" } }), { phone: "+962 79 123 4567" });
      expect(prisma.contact.findFirst.mock.calls[0][0].where).toEqual({
        workspaceId: "ws1",
        OR: [{ phone: "+962 79 123 4567" }, { phone: "962791234567" }, { phone: "+962791234567" }],
      });
    });

    it.each([
      ["no match", { phone: "+962791234567" }, true],
      ["missing path", {}, false],
      ["too short", { phone: "123" }, false],
      ["object value", { phone: { x: 1 } }, false],
    ])("returns no_contact and runs nothing (%s)", async (_l, body, looked) => {
      expect(await svc.startWebhookRun(hook({ identifier: { type: "phone", path: "phone" } }), body as Record<string, unknown>)).toBe("no_contact");
      expect(prisma.contact.findFirst).toHaveBeenCalledTimes(looked ? 1 : 0);
      expect(prisma.workflowRun.create).not.toHaveBeenCalled();
    });

    it("by id is scoped to the workspace", async () => {
      await svc.startWebhookRun(hook({ identifier: { type: "id", path: "cid" } }), { cid: "c1" });
      expect(prisma.contact.findFirst.mock.calls[0][0].where).toEqual({ id: "c1", workspaceId: "ws1" });
    });
  });
});
