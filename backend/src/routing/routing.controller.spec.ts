import { BadRequestException, NotFoundException } from "@nestjs/common";
import { ConversationStateScheduler } from "./conversation-state.scheduler";
import { RoutingConversationsController, parseAssignTarget } from "./routing.controller";

describe("parseAssignTarget", () => {
  it.each([
    [{ type: "user", userId: "u1" }, { type: "user", userId: "u1" }],
    [{ type: "team", teamId: "t1", mode: "least_open", onlineOnly: true }, { type: "team", teamId: "t1", mode: "least_open", onlineOnly: true }],
    [{ type: "team", teamId: "t1" }, { type: "team", teamId: "t1" }],
    [{ type: "workspace", mode: "round_robin" }, { type: "workspace", mode: "round_robin" }],
    [{ type: "ai", extra: 1 }, { type: "ai" }],
    [{ type: "unassign" }, { type: "unassign" }],
  ])("accepts %j", (raw, out) => {
    expect(parseAssignTarget(raw)).toEqual(out);
  });

  it.each([[{}], [{ type: "user" }], [{ type: "team" }], [{ type: "team", teamId: "t", mode: "x" }], [{ type: "workspace", mode: "manual" }], [null]])(
    "rejects %j",
    (raw) => {
      expect(() => parseAssignTarget(raw)).toThrow(BadRequestException);
    },
  );
});

describe("RoutingConversationsController", () => {
  function build(visible = true) {
    const prisma = { conversation: { findFirst: jest.fn().mockResolvedValue({ id: "c1", status: "closed" }) } };
    const state = {
      closeConversation: jest.fn().mockResolvedValue({ changed: true }),
      openConversation: jest.fn().mockResolvedValue({ changed: true }),
      snooze: jest.fn(),
      unsnooze: jest.fn().mockResolvedValue({ changed: true }),
    };
    const assignment = {
      assign: jest.fn().mockResolvedValue({ assigned: true, userId: "u1", teamId: null }),
      takeover: jest.fn().mockResolvedValue({ assigned: true, userId: "me", teamId: null }),
      handback: jest.fn().mockResolvedValue({ assigned: true, userId: null, teamId: null }),
    };
    const collaborators = { list: jest.fn().mockResolvedValue([]), add: jest.fn(), remove: jest.fn() };
    const perm = {
      assertConversationVisible: jest.fn(async () => {
        if (!visible) throw new NotFoundException();
      }),
    };
    const ctl = new RoutingConversationsController(prisma as never, state as never, assignment as never, collaborators as never, perm as never);
    return { ctl, state, assignment, collaborators, perm };
  }
  const viewer = { userId: "me" };

  it("close passes the closing notes as a user close and returns the state", async () => {
    const t = build();
    const res = await t.ctl.close("ws1", "me", viewer, "c1", { categoryName: "Converted", summary: "ok" });
    expect(t.state.closeConversation).toHaveBeenCalledWith("ws1", "c1", {
      source: "user",
      actorId: "me",
      categoryId: null,
      categoryName: "Converted",
      summary: "ok",
    });
    expect(res).toEqual({ ok: true, changed: true, conversation: { id: "c1", status: "closed" } });
  });

  it("every action 404s a hidden conversation before acting", async () => {
    const t = build(false);
    await expect(t.ctl.close("ws1", "me", viewer, "c1", {})).rejects.toBeInstanceOf(NotFoundException);
    await expect(t.ctl.open("ws1", "me", viewer, "c1")).rejects.toBeInstanceOf(NotFoundException);
    await expect(t.ctl.snooze("ws1", "me", viewer, "c1", { until: "2027-01-01T00:00:00Z" })).rejects.toBeInstanceOf(NotFoundException);
    await expect(t.ctl.assign("ws1", "me", viewer, "c1", { target: { type: "ai" } })).rejects.toBeInstanceOf(NotFoundException);
    await expect(t.ctl.takeover("ws1", "me", viewer, "c1")).rejects.toBeInstanceOf(NotFoundException);
    await expect(t.ctl.addCollaborator("ws1", "me", viewer, "c1", { userId: "u2" })).rejects.toBeInstanceOf(NotFoundException);
    expect(t.state.closeConversation).not.toHaveBeenCalled();
    expect(t.assignment.assign).not.toHaveBeenCalled();
    expect(t.collaborators.add).not.toHaveBeenCalled();
  });

  it("assign parses the target and acts as the user", async () => {
    const t = build();
    const res = await t.ctl.assign("ws1", "me", viewer, "c1", { target: { type: "team", teamId: "t1" } });
    expect(t.assignment.assign).toHaveBeenCalledWith("ws1", "c1", { type: "team", teamId: "t1" }, { type: "user", id: "me" });
    expect(res).toMatchObject({ assigned: true, userId: "u1" });
  });

  it("snooze parses the ISO time", async () => {
    const t = build();
    await t.ctl.snooze("ws1", "me", viewer, "c1", { until: "2027-01-01T09:00:00.000Z" });
    expect(t.state.snooze).toHaveBeenCalledWith("ws1", "c1", new Date("2027-01-01T09:00:00.000Z"), "me");
  });
});

describe("ConversationStateScheduler", () => {
  it("runs both sweeps, survives a failing one, and skips an overlapping tick", async () => {
    let release!: () => void;
    const state = {
      sweepSnoozes: jest.fn(() => new Promise<number>((r) => (release = () => r(2)))),
      sweepAutoClose: jest.fn().mockRejectedValue(new Error("db")),
    };
    const s = new ConversationStateScheduler(state as never);
    const first = s.tick();
    expect(await s.tick()).toBeNull();
    release();
    expect(await first).toEqual({ unsnoozed: 2, closed: 0 });
    expect(state.sweepAutoClose).toHaveBeenCalledTimes(1);
  });
});
