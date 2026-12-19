import { cancelRuns, recordRunEvent } from "./workflow-run-end";

describe("workflow run end helpers", () => {
  it("cancelRuns cancels active runs with a reason and records workflow_ended on their conversation", async () => {
    const prisma: any = {
      workflowRun: {
        findMany: jest.fn().mockResolvedValue([
          { id: "r1", workspaceId: "ws1", workflowId: "wf1", conversationId: "v1", contactId: "c1", isTest: false },
          { id: "r2", workspaceId: "ws1", workflowId: "wf1", conversationId: null, contactId: "c2", isTest: false },
          { id: "r3", workspaceId: "ws1", workflowId: "wf1", conversationId: "v3", contactId: "c3", isTest: false },
        ]),
        updateMany: jest.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 }),
      },
      workflow: { findMany: jest.fn().mockResolvedValue([{ id: "wf1", name: "Welcome" }]) },
    };
    const events = { record: jest.fn().mockResolvedValue({ id: "e" }) };
    const n = await cancelRuns(prisma, events as never, { workflowId: "wf1" }, "stopped");
    expect(n).toBe(2);
    expect(prisma.workflowRun.findMany.mock.calls[0][0].where).toEqual({ workflowId: "wf1", status: { in: ["running", "waiting"] } });
    expect(prisma.workflowRun.updateMany).toHaveBeenCalledWith({
      where: { id: "r1", status: { in: ["running", "waiting"] } },
      data: expect.objectContaining({ status: "cancelled", endReason: "stopped", resumeAt: null }),
    });
    // r2 has no conversation; r3 lost the race (count 0): one event only.
    expect(events.record).toHaveBeenCalledTimes(1);
    expect(events.record).toHaveBeenCalledWith({
      workspaceId: "ws1",
      conversationId: "v1",
      contactId: "c1",
      type: "workflow_ended",
      actor: { type: "workflow", id: "wf1" },
      data: { workflowId: "wf1", workflowName: "Welcome", endReason: "stopped" },
    });
  });

  it("recordRunEvent skips test runs, conversation-less runs and never throws", async () => {
    const events = { record: jest.fn().mockRejectedValue(new Error("db")) };
    await recordRunEvent(events as never, { workspaceId: "ws1", workflowId: "wf1", conversationId: "v1", isTest: true }, "workflow_started", {});
    await recordRunEvent(events as never, { workspaceId: "ws1", workflowId: "wf1", conversationId: null }, "workflow_started", {});
    expect(events.record).not.toHaveBeenCalled();
    await expect(recordRunEvent(events as never, { workspaceId: "ws1", workflowId: "wf1", conversationId: "v1" }, "workflow_started", { workflowName: "W" })).resolves.toBeUndefined();
    expect(events.record.mock.calls[0][0]).toMatchObject({ type: "workflow_started", data: { workflowId: "wf1", workflowName: "W" } });
    expect(events.record.mock.calls[0][0].data.endReason).toBeUndefined();
  });
});
