jest.mock("cron-parser", () => ({ parseExpression: jest.fn() }));
import { parseExpression } from "cron-parser";
import { WorkflowRunPollerScheduler } from "./workflow-run-poller.scheduler";

describe("WorkflowRunPollerScheduler", () => {
  let prisma: {
    workflowRun: { findMany: jest.Mock; updateMany: jest.Mock };
    workflow: { findMany: jest.Mock; update: jest.Mock };
  };
  let runner: { run: jest.Mock };
  let dispatch: { startRun: jest.Mock };
  let isLocked: jest.Mock;
  let scheduler: WorkflowRunPollerScheduler;

  beforeEach(() => {
    prisma = {
      workflowRun: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      workflow: { findMany: jest.fn().mockResolvedValue([]), update: jest.fn().mockResolvedValue({}) },
    };
    runner = { run: jest.fn().mockResolvedValue(undefined) };
    dispatch = { startRun: jest.fn().mockResolvedValue({ id: "run1" }) };
    isLocked = jest.fn().mockResolvedValue(false);
    scheduler = new WorkflowRunPollerScheduler(
      prisma as never,
      runner as never,
      dispatch as never,
      { isLocked } as never,
    );
    (parseExpression as jest.Mock).mockReset();
  });

  describe("resumeDueRuns", () => {
    it("resumes every waiting run whose resumeAt has passed", async () => {
      prisma.workflowRun.findMany.mockResolvedValue([{ id: "run1", workspaceId: "ws1" }, { id: "run2", workspaceId: "ws1" }]);
      await scheduler.resumeDueRuns();
      expect(prisma.workflowRun.findMany).toHaveBeenCalledWith({
        where: { status: "waiting", resumeAt: { lte: expect.any(Date) } },
        select: { id: true, workspaceId: true },
      });
      expect(prisma.workflowRun.updateMany).toHaveBeenCalledWith({
        where: { id: "run1", status: "waiting" },
        data: { status: "running" },
      });
      expect(runner.run).toHaveBeenCalledWith("run1");
      expect(runner.run).toHaveBeenCalledWith("run2");
    });

    it("keeps resuming the rest of the batch if one run's resume throws", async () => {
      prisma.workflowRun.findMany.mockResolvedValue([{ id: "run1", workspaceId: "ws1" }, { id: "run2", workspaceId: "ws1" }]);
      runner.run.mockRejectedValueOnce(new Error("boom"));
      await expect(scheduler.resumeDueRuns()).resolves.toBeUndefined();
      expect(runner.run).toHaveBeenCalledWith("run2");
    });

    it("skips a run that another poller tick already claimed (updateMany matches zero rows)", async () => {
      prisma.workflowRun.findMany.mockResolvedValue([{ id: "run1", workspaceId: "ws1" }, { id: "run2", workspaceId: "ws1" }]);
      prisma.workflowRun.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
      await scheduler.resumeDueRuns();
      expect(runner.run).not.toHaveBeenCalledWith("run1");
      expect(runner.run).toHaveBeenCalledWith("run2");
      expect(runner.run).toHaveBeenCalledTimes(1);
    });
  });

  describe("payment lock: resumeDueRuns", () => {
    it("leaves a locked workspace's run waiting: no claim, no run, no failure", async () => {
      prisma.workflowRun.findMany.mockResolvedValue([
        { id: "run1", workspaceId: "locked" },
        { id: "run2", workspaceId: "ok" },
      ]);
      isLocked.mockImplementation(async (ws: string) => ws === "locked");
      await scheduler.resumeDueRuns();
      expect(prisma.workflowRun.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.workflowRun.updateMany).toHaveBeenCalledWith({
        where: { id: "run2", status: "waiting" },
        data: { status: "running" },
      });
      expect(runner.run).toHaveBeenCalledTimes(1);
      expect(runner.run).toHaveBeenCalledWith("run2");
    });

    it("resumes the same run once the workspace is cleared", async () => {
      prisma.workflowRun.findMany.mockResolvedValue([{ id: "run1", workspaceId: "w" }]);
      isLocked.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      await scheduler.resumeDueRuns();
      expect(runner.run).not.toHaveBeenCalled();
      await scheduler.resumeDueRuns();
      expect(runner.run).toHaveBeenCalledWith("run1");
    });

    it("skips (fail closed) when the lock lookup throws, and carries on", async () => {
      prisma.workflowRun.findMany.mockResolvedValue([
        { id: "run1", workspaceId: "a" },
        { id: "run2", workspaceId: "b" },
      ]);
      isLocked.mockRejectedValueOnce(new Error("db")).mockResolvedValueOnce(false);
      await scheduler.resumeDueRuns();
      expect(runner.run).toHaveBeenCalledTimes(1);
      expect(runner.run).toHaveBeenCalledWith("run2");
    });
  });

  describe("payment lock: fireDueSchedules", () => {
    it("consumes the occurrence without starting a run for a locked workspace", async () => {
      const occurrence = new Date("2026-09-15T09:00:00Z");
      prisma.workflow.findMany.mockResolvedValue([
        { id: "wf1", workspaceId: "ws1", triggerConfig: { cron: "0 9 * * *" }, lastScheduledAt: null },
      ]);
      (parseExpression as jest.Mock).mockReturnValue({ prev: () => ({ toDate: () => occurrence }) });
      isLocked.mockResolvedValue(true);
      await scheduler.fireDueSchedules();
      expect(dispatch.startRun).not.toHaveBeenCalled();
      expect(prisma.workflow.update).toHaveBeenCalledWith({
        where: { id: "wf1" },
        data: { lastScheduledAt: occurrence },
      });
    });
  });

  describe("fireDueSchedules", () => {
    const workflow = (over: Record<string, unknown> = {}) => ({
      id: "wf1",
      workspaceId: "ws1",
      triggerType: "schedule",
      status: "active",
      triggerConfig: { cron: "0 9 * * *" },
      lastScheduledAt: null,
      steps: { entry: null, steps: {} },
      ...over,
    });

    it("fires when the most recent cron occurrence is newer than lastScheduledAt", async () => {
      prisma.workflow.findMany.mockResolvedValue([workflow()]);
      const occurrence = new Date("2026-09-15T09:00:00Z");
      (parseExpression as jest.Mock).mockReturnValue({ prev: () => ({ toDate: () => occurrence }) });

      await scheduler.fireDueSchedules();

      expect(prisma.workflow.update).toHaveBeenCalledWith({
        where: { id: "wf1" },
        data: { lastScheduledAt: occurrence },
      });
      expect(dispatch.startRun).toHaveBeenCalledWith(
        expect.objectContaining({ id: "wf1" }),
        { firedAt: occurrence.toISOString() },
        false,
      );
    });

    it("does not re-fire an occurrence already recorded in lastScheduledAt", async () => {
      const occurrence = new Date("2026-09-15T09:00:00Z");
      prisma.workflow.findMany.mockResolvedValue([workflow({ lastScheduledAt: occurrence })]);
      (parseExpression as jest.Mock).mockReturnValue({ prev: () => ({ toDate: () => occurrence }) });

      await scheduler.fireDueSchedules();

      expect(dispatch.startRun).not.toHaveBeenCalled();
    });

    it("skips a schedule workflow with no cron in triggerConfig", async () => {
      prisma.workflow.findMany.mockResolvedValue([workflow({ triggerConfig: {} })]);
      await scheduler.fireDueSchedules();
      expect(parseExpression).not.toHaveBeenCalled();
      expect(dispatch.startRun).not.toHaveBeenCalled();
    });

    it("logs and continues when a workflow's cron expression is invalid", async () => {
      prisma.workflow.findMany.mockResolvedValue([workflow(), workflow({ id: "wf2" })]);
      (parseExpression as jest.Mock)
        .mockImplementationOnce(() => {
          throw new Error("bad cron");
        })
        .mockReturnValueOnce({ prev: () => ({ toDate: () => new Date("2026-09-15T09:00:00Z") }) });

      await expect(scheduler.fireDueSchedules()).resolves.toBeUndefined();
      expect(dispatch.startRun).toHaveBeenCalledTimes(1);
    });
  });
});

describe("WorkflowRunPollerScheduler.expireOldRuns (7-day run lifetime)", () => {
  it("cancels active runs started more than 7 days ago with endReason lifetime_cap", async () => {
    const prisma: any = {
      workflowRun: {
        findMany: jest.fn().mockResolvedValue([{ id: "old", workspaceId: "ws1", workflowId: "wf1", conversationId: null, contactId: "c1", isTest: false }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      workflow: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const s = new WorkflowRunPollerScheduler(prisma, {} as never, {} as never, { isLocked: jest.fn() } as never);
    const now = new Date("2026-12-19T00:00:00Z");
    expect(await s.expireOldRuns(now)).toBe(1);
    expect(prisma.workflowRun.findMany.mock.calls[0][0].where).toEqual({
      startedAt: { lt: new Date("2026-12-12T00:00:00Z") },
      status: { in: ["running", "waiting"] },
    });
    expect(prisma.workflowRun.updateMany.mock.calls[0][0].data).toMatchObject({ status: "cancelled", endReason: "lifetime_cap" });
  });
  it("never throws", async () => {
    const prisma: any = { workflowRun: { findMany: jest.fn().mockRejectedValue(new Error("db")) } };
    const s = new WorkflowRunPollerScheduler(prisma, {} as never, {} as never, { isLocked: jest.fn() } as never);
    await expect(s.expireOldRuns()).resolves.toBe(0);
  });
});
