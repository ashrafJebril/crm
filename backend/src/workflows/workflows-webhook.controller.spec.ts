import { WorkflowsWebhookController } from "./workflows-webhook.controller";

describe("WorkflowsWebhookController payment lock", () => {
  const wf = { id: "wf1", workspaceId: "ws1", status: "active", steps: {} };
  const call = (dispatch: unknown) =>
    new WorkflowsWebhookController(dispatch as never).receive("wf1", { a: 1 }, { workflow: wf } as never);

  it("answers 200 and skips when the dispatcher drops the run (locked)", async () => {
    const dispatch = { startTriggeredRun: jest.fn().mockResolvedValue(null) };
    await expect(call(dispatch)).resolves.toEqual({ ok: true, skipped: true });
    expect(dispatch.startTriggeredRun).toHaveBeenCalledWith(wf, { a: 1 });
  });

  it("answers ok when a run starts", async () => {
    const dispatch = { startTriggeredRun: jest.fn().mockResolvedValue({ id: "r" }) };
    await expect(call(dispatch)).resolves.toEqual({ ok: true });
  });
});

describe("WorkflowsWebhookController — parity contact lookup / variables", () => {
  const wf = (triggerConfig: unknown, status = "active") => ({ id: "wf1", workspaceId: "ws1", status, steps: {}, triggerConfig });
  const call = (dispatch: unknown, w: unknown) => new WorkflowsWebhookController(dispatch as never).receive("wf1", { a: 1 }, { workflow: w } as never);

  it("uses the webhook path when an identifier is configured", async () => {
    const dispatch = { startWebhookRun: jest.fn().mockResolvedValue({ id: "r" }), startTriggeredRun: jest.fn() };
    const w = wf({ identifier: { type: "email", path: "email" } });
    await expect(call(dispatch, w)).resolves.toEqual({ ok: true });
    expect(dispatch.startWebhookRun).toHaveBeenCalledWith(w, { a: 1 });
    expect(dispatch.startTriggeredRun).not.toHaveBeenCalled();
  });

  it("answers 200 skipped contact_not_found when no contact matches", async () => {
    const dispatch = { startWebhookRun: jest.fn().mockResolvedValue("no_contact") };
    await expect(call(dispatch, wf({ identifier: { type: "phone", path: "p" } }))).resolves.toEqual({ ok: true, skipped: true, reason: "contact_not_found" });
  });

  it("variable mappings alone also use the webhook path; a gated run answers skipped", async () => {
    const dispatch = { startWebhookRun: jest.fn().mockResolvedValue(null) };
    await expect(call(dispatch, wf({ variables: [{ path: "a", var: "a" }] }))).resolves.toEqual({ ok: true, skipped: true });
  });

  it("an inactive workflow runs nothing", async () => {
    const dispatch = { startWebhookRun: jest.fn(), startTriggeredRun: jest.fn() };
    await expect(call(dispatch, wf({ identifier: { type: "id", path: "id" } }, "stopped"))).resolves.toEqual({ ok: true, skipped: true });
    expect(dispatch.startWebhookRun).not.toHaveBeenCalled();
  });
});
