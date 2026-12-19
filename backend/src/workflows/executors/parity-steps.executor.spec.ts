import { MAX_TRIGGER_DEPTH, ParityStepExecutors } from "./parity-steps.executor";
import { StepRun } from "./step-outcome";

describe("ParityStepExecutors", () => {
  let prisma: any;
  let assignment: { assign: jest.Mock };
  let state: { open: jest.Mock; close: jest.Mock };
  let lifecycle: { setContactLifecycle: jest.Mock; isBlocked: jest.Mock; listStages: jest.Mock };
  let capi: { enqueue: jest.Mock };
  let orders: { create: jest.Mock };
  let notifications: { notify: jest.Mock };
  let starter: { startManualRun: jest.Mock };
  let exec: ParityStepExecutors;

  const run = (over: Partial<StepRun> = {}): StepRun => ({
    id: "run1",
    workspaceId: "ws1",
    workflowId: "wf1",
    contactId: "c1",
    conversationId: "v1",
    context: { trigger: { contact: { id: "c1", name: "Sara" } }, steps: {}, vars: { total: "120.5", sum: "Paid {{x}}" } },
    isTest: false,
    ...over,
  });

  beforeEach(() => {
    prisma = {
      conversation: { findFirst: jest.fn().mockResolvedValue({ id: "v-latest" }) },
      workspaceMember: { findMany: jest.fn().mockResolvedValue([{ userId: "u1" }]), findFirst: jest.fn().mockResolvedValue({ id: "m1" }) },
      note: { create: jest.fn().mockResolvedValue({ id: "n1" }) },
      workflow: { findFirst: jest.fn() },
    };
    assignment = { assign: jest.fn().mockResolvedValue({ assigned: true, userId: "u2", teamId: "t1" }) };
    state = { open: jest.fn().mockResolvedValue(undefined), close: jest.fn().mockResolvedValue(undefined) };
    lifecycle = { setContactLifecycle: jest.fn().mockResolvedValue({ changed: true, from: "lead", to: "customer" }), isBlocked: jest.fn(), listStages: jest.fn() };
    capi = { enqueue: jest.fn().mockResolvedValue({ id: "e1", status: "queued" }) };
    orders = { create: jest.fn().mockResolvedValue({ id: "o1", publicId: "ORD-1", adReferralId: null }) };
    notifications = { notify: jest.fn().mockResolvedValue(1) };
    starter = { startManualRun: jest.fn().mockResolvedValue({ id: "child1" }) };
    exec = new ParityStepExecutors(prisma, assignment, state as never, lifecycle, capi, orders, notifications as never, undefined, undefined, starter);
  });

  describe("assign", () => {
    it.each([
      [{ target: "user", userId: "u9" }, { type: "user", userId: "u9" }],
      [{ target: "team", teamId: "t1", mode: "round_robin", onlineOnly: true }, { type: "team", teamId: "t1", mode: "round_robin", onlineOnly: true }],
      [{ target: "workspace", mode: "least_open" }, { type: "workspace", mode: "least_open", onlineOnly: undefined }],
      [{ target: "workspace", mode: "manual" }, { type: "workspace", mode: undefined, onlineOnly: undefined }],
      [{ target: "ai" }, { type: "ai" }],
      [{ target: "unassign" }, { type: "unassign" }],
    ])("%j → %j (actor = workflow)", async (config, target) => {
      const out = await exec.assign(run(), config as never);
      expect(assignment.assign).toHaveBeenCalledWith("ws1", "v1", target, { type: "workflow", id: "wf1" });
      expect(out.failed).toBe(false);
    });
    it("nobody qualified → failed (failure lane when enabled)", async () => {
      assignment.assign.mockResolvedValue({ assigned: false, userId: null, teamId: "t1" });
      expect((await exec.assign(run(), { target: "team", teamId: "t1" })).failed).toBe(true);
    });
    it("uses the contact's latest conversation when the run has none", async () => {
      await exec.assign(run({ conversationId: null }), { target: "ai" });
      expect(assignment.assign.mock.calls[0][1]).toBe("v-latest");
    });
    it("fails clearly when the assignment service is absent", async () => {
      exec = new ParityStepExecutors(prisma);
      await expect(exec.assign(run(), { target: "ai" })).rejects.toThrow(/Assignment is not available/);
    });
  });

  describe("open / close conversation", () => {
    it("opens as the workflow", async () => {
      await exec.openConversation(run());
      expect(state.open).toHaveBeenCalledWith("ws1", "v1", { source: "workflow", actorId: "wf1" });
    });
    it("closes with a category and a resolved summary", async () => {
      await exec.closeConversation(run({ context: { trigger: { contact: { name: "Sara" } }, steps: {} } }), { categoryName: " Lost ", summary: "Closed {{trigger.contact.name}}" });
      expect(state.close).toHaveBeenCalledWith("ws1", "v1", { source: "workflow", actorId: "wf1", categoryName: "Lost", summary: "Closed Sara" });
    });
    it("fails without a conversation", async () => {
      prisma.conversation.findFirst.mockResolvedValue(null);
      await expect(exec.openConversation(run({ conversationId: null, contactId: null, context: { trigger: {}, steps: {} } }))).rejects.toThrow(/needs a conversation/);
    });
    it("fails clearly when the routing service is absent", async () => {
      exec = new ParityStepExecutors(prisma);
      await expect(exec.closeConversation(run(), {})).rejects.toThrow(/not available/);
    });
  });

  describe("add_comment", () => {
    it("writes a system note on the conversation, keeps member mentions only and notifies them", async () => {
      prisma.workspaceMember.findMany.mockResolvedValue([{ userId: "u1" }]);
      const out = await exec.addComment(run(), { text: "Hot lead {{trigger.contact.name}} @[Roaa](user:u1) @[Ghost](user:zz)", mentions: ["u1"] });
      expect(prisma.note.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ workspaceId: "ws1", contactId: "c1", conversationId: "v1", authorUserId: null, body: "Hot lead Sara @[Roaa](user:u1) @[Ghost](user:zz)", mentions: ["u1"] }),
      });
      expect(notifications.notify).toHaveBeenCalledWith("ws1", ["u1"], expect.objectContaining({ type: "mention", recordKind: "conversation", recordId: "v1" }));
      expect(out.output).toMatchObject({ ok: true, noteId: "n1", mentions: ["u1"], notified: 1 });
    });
    it("refuses an empty comment", async () => {
      await expect(exec.addComment(run(), { text: "{{vars.nothing}}" })).rejects.toThrow(/empty/);
    });
    it("needs a contact", async () => {
      await expect(exec.addComment(run({ contactId: null, context: { trigger: {}, steps: {} } }), { text: "x" })).rejects.toThrow(/needs a contact/);
    });
  });

  describe("trigger_workflow", () => {
    const target = (over = {}) => ({ id: "wf2", workspaceId: "ws1", name: "Follow up", status: "active", triggerType: "manual", steps: {}, ...over });
    it("starts a published manual workflow for the contact (with the step and the chain depth)", async () => {
      prisma.workflow.findFirst.mockResolvedValue(target());
      const out = await exec.triggerWorkflow(run(), { workflowId: "wf2", stepId: "s3" });
      expect(starter.startManualRun).toHaveBeenCalledWith(target(), {
        contactId: "c1",
        conversationId: "v1",
        stepId: "s3",
        triggeredBy: { type: "workflow", id: "wf1", runId: "run1" },
        depth: 1,
      });
      expect(out).toEqual({ output: { ok: true, workflowId: "wf2", runId: "child1", skipped: false }, failed: false });
    });
    it.each([
      [null, /no longer exists/],
      [target({ status: "draft" }), /not published/],
      [target({ triggerType: "contact_created" }), /Manual trigger/],
      [target({ id: "wf1" }), /itself/],
    ])("refuses %j", async (row, err) => {
      prisma.workflow.findFirst.mockResolvedValue(row);
      await expect(exec.triggerWorkflow(run(), { workflowId: "wf2" })).rejects.toThrow(err);
    });
    it("limits chains", async () => {
      prisma.workflow.findFirst.mockResolvedValue(target());
      await expect(exec.triggerWorkflow(run({ context: { trigger: { depth: MAX_TRIGGER_DEPTH }, steps: {} } }), { workflowId: "wf2" })).rejects.toThrow(/limited/);
    });
    it("a skipped child (already running, blocked…) is a step failure", async () => {
      prisma.workflow.findFirst.mockResolvedValue(target());
      starter.startManualRun.mockResolvedValue(null);
      expect((await exec.triggerWorkflow(run(), { workflowId: "wf2" })).failed).toBe(true);
    });
  });

  describe("update_lifecycle / CAPI / orders", () => {
    it("moves the lifecycle through the stage service as the workflow", async () => {
      await exec.updateLifecycle(run(), { key: "customer" });
      expect(lifecycle.setContactLifecycle).toHaveBeenCalledWith("ws1", "c1", "customer", { type: "workflow", id: "wf1" }, { conversationId: "v1" });
      await exec.updateLifecycle(run(), { key: null });
      expect(lifecycle.setContactLifecycle.mock.calls[1][2]).toBeNull();
    });
    it("queues a Purchase CAPI event with a resolved value, idempotent per run", async () => {
      const out = await exec.sendCapiEvent(run(), { eventName: "Purchase", value: "{{vars.total}}", currency: "JOD" });
      expect(capi.enqueue).toHaveBeenCalledWith("ws1", { eventName: "Purchase", contactId: "c1", conversationId: "v1", value: 120.5, currency: "JOD", eventId: "wf_run1_Purchase" });
      expect(out.failed).toBeUndefined();
    });
    it("a Lead event needs no value; a disabled CAPI is a step failure", async () => {
      capi.enqueue.mockResolvedValue(null);
      const out = await exec.sendCapiEvent(run(), { eventName: "Lead" });
      expect(capi.enqueue.mock.calls[0][1]).toMatchObject({ eventName: "Lead", value: null });
      expect(out.failed).toBe(true);
    });
    it("refuses a bad CAPI value", async () => {
      await expect(exec.sendCapiEvent(run(), { eventName: "Purchase", value: "abc" })).rejects.toThrow(/not a valid amount/);
      await expect(exec.sendCapiEvent(run(), { eventName: "Purchase", value: "{{vars.none}}" })).rejects.toThrow(/needs a value/);
    });
    it("creates an order (Arabic digits accepted) and exposes its id as {{vars.order_id}}", async () => {
      const out = await exec.createOrder(run(), { value: "١٢٠", currency: "JOD", note: "From {{trigger.contact.name}}" });
      expect(orders.create).toHaveBeenCalledWith("ws1", { contactId: "c1", conversationId: "v1", value: 120, currency: "JOD", note: "From Sara" }, { type: "workflow", id: "wf1" });
      expect(out.vars).toEqual({ order_id: "ORD-1" });
    });
    it("absent services fail with a clear error", async () => {
      exec = new ParityStepExecutors(prisma);
      await expect(exec.updateLifecycle(run(), { key: "x" })).rejects.toThrow(/Lifecycle stages is not available/);
      await expect(exec.sendCapiEvent(run(), { eventName: "Lead" })).rejects.toThrow(/Conversions API is not available/);
      await expect(exec.createOrder(run(), { value: "1" })).rejects.toThrow(/Orders is not available/);
    });
  });
});
