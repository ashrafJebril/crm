import { BadRequestException, ForbiddenException, NotFoundException, PayloadTooLargeException } from "@nestjs/common";
import { EXPORT_FORMAT, EXPORT_SCHEMA_VERSION, MAX_EXPORT_BYTES } from "./workflows.dto";
import { stepFailed, WorkflowsService } from "./workflows.service";

describe("WorkflowsService — parity", () => {
  let prisma: any;
  let dispatch: { startRun: jest.Mock; startManualRun: jest.Mock };
  let perm: { visibleConversationIds: jest.Mock; viewerCan: jest.Mock };
  let events: { record: jest.Mock };
  let svc: WorkflowsService;

  const GRAPH = { entry: "s1", steps: { s1: { id: "s1", type: "add_comment", config: { text: "hi" } } } };
  const row = (over: Record<string, unknown> = {}) => ({
    id: "wf1",
    workspaceId: "ws1",
    name: "Welcome",
    description: "greets",
    status: "active",
    triggerType: "conversation_opened",
    triggerConfig: { sources: ["contact"] },
    steps: GRAPH,
    settings: { oncePerContact: true },
    version: 3,
    webhookSecret: null,
    systemKey: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...over,
  });
  const runRow = (over: Record<string, unknown> = {}) => ({
    id: "r1",
    workflowId: "wf1",
    workspaceId: "ws1",
    status: "waiting",
    context: { trigger: {} },
    stepsSnapshot: GRAPH,
    result: {},
    isTest: false,
    error: null,
    startedAt: new Date(0),
    completedAt: null,
    contactId: "c1",
    conversationId: "v1",
    endReason: null,
    ...over,
  });

  beforeEach(() => {
    prisma = {
      workflow: {
        findFirst: jest.fn().mockResolvedValue(row()),
        findMany: jest.fn().mockResolvedValue([{ id: "wf1", name: "Welcome", settings: {} }]),
        create: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ ...row(), ...data, id: "wf2" })),
        update: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ ...row(), ...data })),
      },
      workflowRun: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(runRow()),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(0),
      },
      contact: { findFirst: jest.fn().mockResolvedValue({ id: "c1" }), findMany: jest.fn().mockResolvedValue([{ id: "c1", name: "Sara" }]) },
    };
    dispatch = { startRun: jest.fn(), startManualRun: jest.fn().mockResolvedValue({ id: "r9" }) };
    perm = { visibleConversationIds: jest.fn().mockResolvedValue(null), viewerCan: jest.fn().mockResolvedValue(true) };
    events = { record: jest.fn().mockResolvedValue({}) };
    svc = new WorkflowsService(prisma, dispatch as never, perm as never, events as never);
  });

  describe("publish / stop / unpublish", () => {
    it("shape carries version, settings and description", async () => {
      expect(await svc.get("ws1", "wf1")).toMatchObject({ version: 3, settings: { oncePerContact: true }, description: "greets" });
    });

    it("stop: status stopped and every active run leaves with endReason stopped", async () => {
      prisma.workflowRun.findMany.mockResolvedValue([runRow({ id: "a" }), runRow({ id: "b", status: "running" })]);
      const out = await svc.stop("ws1", "wf1");
      expect(prisma.workflow.update).toHaveBeenCalledWith({ where: { id: "wf1" }, data: { status: "stopped" } });
      expect(prisma.workflowRun.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { workspaceId: "ws1", workflowId: "wf1", status: { in: ["running", "waiting"] } } }),
      );
      expect(prisma.workflowRun.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "a", status: { in: ["running", "waiting"] } }, data: expect.objectContaining({ status: "cancelled", endReason: "stopped", resumeAt: null }) }),
      );
      expect(out).toMatchObject({ status: "stopped", cancelledRuns: 2 });
      expect(events.record).toHaveBeenCalledWith(expect.objectContaining({ type: "workflow_ended", data: expect.objectContaining({ endReason: "stopped" }) }));
    });

    it("unpublish → draft cancels only the waiting runs (endReason deactivated)", async () => {
      await svc.deactivate("ws1", "wf1");
      expect(prisma.workflow.update).toHaveBeenCalledWith({ where: { id: "wf1" }, data: { status: "draft" } });
      expect(prisma.workflowRun.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { workspaceId: "ws1", workflowId: "wf1", status: { in: ["waiting"] } } }));
    });

    it("system workflows can't be stopped, duplicated or exported here", async () => {
      prisma.workflow.findFirst.mockResolvedValue(row({ systemKey: "lifecycle.reminder" }));
      await expect(svc.stop("ws1", "wf1")).rejects.toThrow();
      await expect(svc.duplicate("ws1", "wf1")).rejects.toThrow();
      await expect(svc.exportDoc("ws1", "wf1")).rejects.toThrow();
      expect(prisma.workflow.update).not.toHaveBeenCalled();
    });

    it("publish refuses an invalid stored trigger config", async () => {
      prisma.workflow.findFirst.mockResolvedValue(row({ triggerConfig: { sources: "contact" } }));
      await expect(svc.activate("ws1", "wf1")).rejects.toBeInstanceOf(BadRequestException);
    });

    it("create validates trigger config and settings", async () => {
      await expect(svc.create("ws1", { name: "x", triggerType: "conversation_opened", triggerConfig: { sources: "contact" } } as never)).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.create("ws1", { name: "x", triggerType: "conversation_opened", settings: { oncePerContact: "yes" } } as never)).rejects.toBeInstanceOf(BadRequestException);
      const ok = await svc.create("ws1", { name: "x", triggerType: "conversation_opened", settings: { allowManualStop: true }, description: "d" } as never);
      expect(prisma.workflow.create.mock.calls[0][0].data).toMatchObject({ status: "draft", settings: { allowManualStop: true }, description: "d" });
      expect(ok.status).toBe("draft");
    });
  });

  describe("duplicate", () => {
    it("creates a draft copy with the same graph, config and settings", async () => {
      const out = await svc.duplicate("ws1", "wf1");
      expect(prisma.workflow.create).toHaveBeenCalledWith({
        data: {
          workspaceId: "ws1",
          name: "Welcome (copy)",
          description: "greets",
          status: "draft",
          triggerType: "conversation_opened",
          triggerConfig: { sources: ["contact"] },
          steps: GRAPH,
          settings: { oncePerContact: true },
          webhookSecret: null,
        },
      });
      expect(out.id).toBe("wf2");
    });

    it("a webhook copy gets its own new secret", async () => {
      prisma.workflow.findFirst.mockResolvedValue(row({ triggerType: "webhook", webhookSecret: "old" }));
      await svc.duplicate("ws1", "wf1");
      const secret = prisma.workflow.create.mock.calls[0][0].data.webhookSecret;
      expect(secret).toMatch(/^[0-9a-f]{48}$/);
      expect(secret).not.toBe("old");
    });

    it("404 for another workspace's workflow", async () => {
      prisma.workflow.findFirst.mockResolvedValue(null);
      await expect(svc.duplicate("ws1", "nope")).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("export / import", () => {
    it("exports a portable document without secrets or ids", async () => {
      prisma.workflow.findFirst.mockResolvedValue(row({ triggerType: "webhook", webhookSecret: "s3cret" }));
      const doc = await svc.exportDoc("ws1", "wf1");
      expect(doc).toMatchObject({ format: EXPORT_FORMAT, schemaVersion: EXPORT_SCHEMA_VERSION, name: "Welcome", steps: GRAPH, settings: { oncePerContact: true } });
      expect(JSON.stringify(doc)).not.toContain("s3cret");
      expect(JSON.stringify(doc)).not.toContain("wf1");
    });

    it("refuses to export more than 400 KB", async () => {
      prisma.workflow.findFirst.mockResolvedValue(row({ description: "x".repeat(MAX_EXPORT_BYTES) }));
      await expect(svc.exportDoc("ws1", "wf1")).rejects.toBeInstanceOf(PayloadTooLargeException);
    });

    it("round-trips: an export imports as a draft", async () => {
      const doc = await svc.exportDoc("ws1", "wf1");
      prisma.workflow.create.mockClear();
      const out = await svc.importDoc("ws1", JSON.parse(JSON.stringify(doc)));
      expect(prisma.workflow.create.mock.calls[0][0].data).toMatchObject({
        workspaceId: "ws1",
        name: "Welcome",
        status: "draft",
        triggerType: "conversation_opened",
        triggerConfig: { sources: ["contact"] },
        steps: GRAPH,
        settings: { oncePerContact: true },
      });
      expect(out.status).toBe("draft");
    });

    const base = () => ({ format: EXPORT_FORMAT, schemaVersion: 1, name: "X", triggerType: "manual", steps: GRAPH });
    it.each([
      ["not an object", [1, 2], BadRequestException],
      ["null", null, BadRequestException],
      ["wrong format", { ...base(), format: "n8n" }, BadRequestException],
      ["newer schema", { ...base(), schemaVersion: 99 }, BadRequestException],
      ["missing schema", { ...base(), schemaVersion: undefined }, BadRequestException],
      ["unknown trigger", { ...base(), triggerType: "nope" }, BadRequestException],
      ["system-only trigger", { ...base(), triggerType: "appointment_reminder" }, BadRequestException],
      ["invalid step graph", { ...base(), steps: { entry: "a", steps: { a: { id: "a", type: "teleport", config: {} } } } }, BadRequestException],
      ["invalid settings", { ...base(), settings: { oncePerContact: 1 } }, BadRequestException],
      ["too large", { ...base(), description: "x".repeat(MAX_EXPORT_BYTES + 1) }, PayloadTooLargeException],
    ])("import refuses %s", async (_l, body, err) => {
      await expect(svc.importDoc("ws1", body)).rejects.toBeInstanceOf(err);
      expect(prisma.workflow.create).not.toHaveBeenCalled();
    });

    it("a nameless import gets a default name; webhooks get a fresh secret", async () => {
      await svc.importDoc("ws1", { ...base(), name: "  ", triggerType: "webhook" });
      const data = prisma.workflow.create.mock.calls[0][0].data;
      expect(data.name).toBe("Imported workflow");
      expect(data.webhookSecret).toMatch(/^[0-9a-f]{48}$/);
    });
  });

  describe("stats", () => {
    it("counts per-step entered/succeeded/failed and runs by status (real runs only)", async () => {
      prisma.workflowRun.findMany.mockResolvedValue([
        { status: "completed", result: { s1: { ok: true }, s2: { inside: true } } },
        { status: "failed", result: { s1: { ok: false, error: "x" } } },
        { status: "waiting", result: { s1: { ok: true }, s2: { inside: false }, q: { timedOut: true } } },
        { status: "cancelled", result: null },
      ]);
      const out = await svc.stats("ws1", "wf1");
      expect(prisma.workflowRun.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { workspaceId: "ws1", workflowId: "wf1", isTest: false }, take: 5000 }));
      expect(out.runs).toEqual({ total: 4, running: 0, waiting: 1, completed: 1, failed: 1, cancelled: 1 });
      expect(out.steps).toEqual({
        s1: { entered: 3, succeeded: 2, failed: 1 },
        s2: { entered: 2, succeeded: 1, failed: 1 },
        q: { entered: 1, succeeded: 0, failed: 1 },
      });
    });

    it("stepFailed reads every failure shape", () => {
      for (const f of [{ ok: false }, { valid: false }, { inside: false }, { timedOut: true }, { skipped: true }]) expect(stepFailed(f)).toBe(true);
      for (const s of [{ ok: true }, { branch: "else" }, null, "x", { waitUntil: "t" }]) expect(stepFailed(s)).toBe(false);
    });
  });

  describe("listRunsPaged", () => {
    it("filters by contact and status, pages, counts and attaches the contact", async () => {
      prisma.workflowRun.findMany.mockResolvedValue([runRow()]);
      prisma.workflowRun.count.mockResolvedValue(57);
      const out = await svc.listRunsPaged("ws1", "wf1", undefined, { contactId: "c1", status: "waiting", limit: 10, offset: 20 });
      const where = { workspaceId: "ws1", workflowId: "wf1", contactId: "c1", status: "waiting" };
      expect(prisma.workflowRun.findMany).toHaveBeenCalledWith({ where, orderBy: { startedAt: "desc" }, take: 10, skip: 20 });
      expect(prisma.workflowRun.count).toHaveBeenCalledWith({ where });
      expect(out).toMatchObject({ total: 57, limit: 10, offset: 20 });
      expect(out.items[0]).toMatchObject({ id: "r1", contactId: "c1", conversationId: "v1", contact: { id: "c1", name: "Sara" } });
    });

    it("clamps the page size to 1..200", async () => {
      await svc.listRunsPaged("ws1", "wf1", undefined, { limit: 5000 });
      expect(prisma.workflowRun.findMany.mock.calls[0][0].take).toBe(200);
      await svc.listRunsPaged("ws1", "wf1", undefined, { limit: 0, offset: -4 });
      expect(prisma.workflowRun.findMany.mock.calls[1][0]).toMatchObject({ take: 50, skip: 0 });
    });

    it("restricted viewers only see runs on conversations they can see", async () => {
      prisma.workflowRun.findMany.mockResolvedValue([runRow({ id: "a", conversationId: "v1" }), runRow({ id: "b", conversationId: "v2" })]);
      perm.visibleConversationIds.mockResolvedValue(new Set(["v1"]));
      const out = await svc.listRunsPaged("ws1", "wf1", { userId: "u" } as never, {});
      expect(out.items.map((r) => r.id)).toEqual(["a"]);
    });
  });

  describe("contact runs and manual stop", () => {
    it("lists the contact's runs with canStop for managers", async () => {
      prisma.workflowRun.findMany.mockResolvedValue([runRow(), runRow({ id: "r2", status: "completed", endReason: "completed" })]);
      const out = await svc.contactRuns("ws1", "c1", undefined, true);
      expect(prisma.workflowRun.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { workspaceId: "ws1", contactId: "c1", isTest: false, status: { in: ["running", "waiting"] } } }));
      expect(out).toEqual([
        expect.objectContaining({ id: "r1", workflowName: "Welcome", canStop: true }),
        expect.objectContaining({ id: "r2", canStop: false, endReason: "completed" }),
      ]);
    });

    it("non-managers can stop only when the workflow allows it", async () => {
      perm.viewerCan.mockResolvedValue(false);
      prisma.workflowRun.findMany.mockResolvedValue([runRow()]);
      expect((await svc.contactRuns("ws1", "c1"))[0].canStop).toBe(false);
      prisma.workflow.findMany.mockResolvedValue([{ id: "wf1", name: "W", settings: { allowManualStop: true } }]);
      expect((await svc.contactRuns("ws1", "c1"))[0].canStop).toBe(true);
    });

    it("404 for an unknown contact", async () => {
      prisma.contact.findFirst.mockResolvedValue(null);
      await expect(svc.contactRuns("ws1", "zz")).rejects.toBeInstanceOf(NotFoundException);
    });

    it("stopRun: a manager stops an active run (endReason manual_stop)", async () => {
      prisma.workflowRun.findMany.mockResolvedValue([runRow()]);
      expect(await svc.stopRun("ws1", "r1")).toEqual({ ok: true, stopped: true });
      expect(prisma.workflowRun.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ endReason: "manual_stop" }) }));
    });

    it("stopRun: a non-manager is refused unless allowManualStop", async () => {
      perm.viewerCan.mockResolvedValue(false);
      prisma.workflow.findFirst.mockResolvedValue({ settings: {}, systemKey: null });
      await expect(svc.stopRun("ws1", "r1")).rejects.toBeInstanceOf(ForbiddenException);
      prisma.workflow.findFirst.mockResolvedValue({ settings: { allowManualStop: true }, systemKey: null });
      prisma.workflowRun.findMany.mockResolvedValue([runRow()]);
      expect(await svc.stopRun("ws1", "r1")).toEqual({ ok: true, stopped: true });
    });

    it("stopRun: system workflow runs are refused; finished runs are a no-op; hidden runs 404", async () => {
      prisma.workflow.findFirst.mockResolvedValue({ settings: {}, systemKey: "lifecycle.x" });
      await expect(svc.stopRun("ws1", "r1")).rejects.toThrow();
      prisma.workflow.findFirst.mockResolvedValue({ settings: {}, systemKey: null });
      prisma.workflowRun.findFirst.mockResolvedValue(runRow({ status: "completed" }));
      expect(await svc.stopRun("ws1", "r1")).toEqual({ ok: true, stopped: false, status: "completed" });
      perm.visibleConversationIds.mockResolvedValue(new Set());
      await expect(svc.stopRun("ws1", "r1")).rejects.toBeInstanceOf(NotFoundException);
      prisma.workflowRun.findFirst.mockResolvedValue(null);
      await expect(svc.stopRun("ws1", "r1")).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("triggerManual", () => {
    beforeEach(() => prisma.workflow.findFirst.mockResolvedValue(row({ triggerType: "manual", triggerConfig: {} })));

    it("starts the run for the contact", async () => {
      const out = await svc.triggerManual("ws1", "wf1", { contactId: "c1", conversationId: "v1", stepId: "s1" }, { userId: "u1" } as never);
      expect(dispatch.startManualRun).toHaveBeenCalledWith(expect.objectContaining({ id: "wf1" }), {
        contactId: "c1",
        conversationId: "v1",
        stepId: "s1",
        triggeredBy: { type: "user", id: "u1" },
      });
      expect(out).toEqual({ ok: true, runId: "r9" });
    });

    it("API keys are recorded as api; a gated contact answers skipped", async () => {
      dispatch.startManualRun.mockResolvedValue(null);
      expect(await svc.triggerManual("ws1", "wf1", { contactId: "c1" }, { userId: "u1", limit: {} } as never)).toEqual({ ok: true, skipped: true });
      expect(dispatch.startManualRun.mock.calls[0][1].triggeredBy).toEqual({ type: "api", id: "u1" });
    });

    it("refuses non-manual or unpublished workflows, hidden conversations and unknown contacts", async () => {
      prisma.workflow.findFirst.mockResolvedValueOnce(row());
      await expect(svc.triggerManual("ws1", "wf1", { contactId: "c1" })).rejects.toBeInstanceOf(BadRequestException);
      prisma.workflow.findFirst.mockResolvedValueOnce(row({ triggerType: "manual", status: "draft" }));
      await expect(svc.triggerManual("ws1", "wf1", { contactId: "c1" })).rejects.toThrow("Publish the workflow first");
      perm.visibleConversationIds.mockResolvedValueOnce(new Set());
      await expect(svc.triggerManual("ws1", "wf1", { contactId: "c1", conversationId: "v9" })).rejects.toBeInstanceOf(NotFoundException);
      dispatch.startManualRun.mockRejectedValueOnce(new Error("Contact not found"));
      await expect(svc.triggerManual("ws1", "wf1", { contactId: "zz" })).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
