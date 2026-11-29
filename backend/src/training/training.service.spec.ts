import { Test } from "@nestjs/testing";
import { TrainingService } from "./training.service";
import { LJoteckClient } from "../integrations/l-joteck.client";
import { PrismaService } from "../prisma/prisma.service";
import { PermissionService } from "../permissions/permission.service";

const VIEWER = { userId: "u1" };

const FLAG = { id: "f1", status: "open", correction: null };

describe("TrainingService", () => {
  let svc: TrainingService;
  let prisma: any;
  let client: any;
  let perms: any;

  beforeEach(async () => {
    prisma = {
      workspace: { findUnique: jest.fn().mockResolvedValue({ lWorkspaceId: "l-ws-1" }) },
      message: { findFirst: jest.fn().mockResolvedValue({ id: "m1", from: "ai", lMessageId: "lm-1" }) },
      user: { findUnique: jest.fn().mockResolvedValue({ name: "Sara" }) },
    };
    perms = { conversationScope: jest.fn().mockResolvedValue({}) };
    client = { request: jest.fn().mockResolvedValue(FLAG) };
    const moduleRef = await Test.createTestingModule({
      providers: [
        TrainingService,
        { provide: PrismaService, useValue: prisma },
        { provide: LJoteckClient, useValue: client },
        { provide: PermissionService, useValue: perms },
      ],
    }).compile();
    svc = moduleRef.get(TrainingService);
  });

  const rejects = async (p: Promise<unknown>, status: number, message: string) => {
    const err: any = await p.then(() => null, (e) => e);
    expect(err).not.toBeNull();
    expect(err.getStatus()).toBe(status);
    expect(err.getResponse()).toMatchObject({ message });
  };

  it("flags an AI message with its lMessageId and the user's name", async () => {
    const res = await svc.flag("ws-1", VIEWER, { messageId: "m1", reason: "wrong price" });
    expect(res).toEqual(FLAG);
    expect(prisma.message.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "m1", workspaceId: "ws-1", conversation: {} } }),
    );
    expect(perms.conversationScope).toHaveBeenCalledWith("ws-1", VIEWER);
    expect(client.request).toHaveBeenCalledWith("/workspaces/l-ws-1/flags", {
      method: "POST",
      body: { message_id: "lm-1", reason: "wrong price", flagged_by_id: "u1", flagged_by_name: "Sara" },
      passErrors: "training.",
    });
  });

  it("refuses a human message (training.not_flaggable)", async () => {
    prisma.message.findFirst.mockResolvedValue({ id: "m1", from: "human", lMessageId: "lm-1" });
    await rejects(svc.flag("ws-1", VIEWER, { messageId: "m1" }), 422, "training.not_flaggable");
    expect(client.request).not.toHaveBeenCalled();
  });

  it("refuses an AI message without lMessageId", async () => {
    prisma.message.findFirst.mockResolvedValue({ id: "m1", from: "ai", lMessageId: null });
    await rejects(svc.flag("ws-1", VIEWER, { messageId: "m1" }), 422, "training.not_flaggable");
  });

  it("404s a message from another workspace", async () => {
    prisma.message.findFirst.mockResolvedValue(null);
    await rejects(svc.flag("ws-1", VIEWER, { messageId: "m9" }), 404, "training.message_not_found");
  });

  it("404s a message in a conversation hidden from the viewer", async () => {
    perms.conversationScope.mockResolvedValue({ assigneeId: "someone-else" });
    prisma.message.findFirst.mockResolvedValue(null);
    await rejects(svc.flag("ws-1", VIEWER, { messageId: "m1" }), 404, "training.message_not_found");
    expect(prisma.message.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "m1", workspaceId: "ws-1", conversation: { assigneeId: "someone-else" } } }),
    );
  });

  it("lists nothing and does not call l when the workspace is not linked", async () => {
    prisma.workspace.findUnique.mockResolvedValue({ lWorkspaceId: null });
    expect(await svc.list("ws-1", "open")).toEqual({ connected: false, flags: [] });
    expect(client.request).not.toHaveBeenCalled();
  });

  it("lists flags from l, filtered by status", async () => {
    client.request.mockResolvedValue([FLAG]);
    expect(await svc.list("ws-1", "open")).toEqual({ connected: true, flags: [FLAG] });
    expect(client.request).toHaveBeenCalledWith("/workspaces/l-ws-1/flags?status=open", { passErrors: "training." });
  });

  it("maps correctReply to correct_reply on train, with a long timeout", async () => {
    await svc.train("ws-1", "f1", { correctReply: "We open at 9." });
    expect(client.request).toHaveBeenCalledWith("/workspaces/l-ws-1/flags/f1/train", {
      method: "POST",
      body: { correct_reply: "We open at 9." },
      passErrors: "training.",
      timeoutMs: 45_000,
    });
  });

  it("dismisses a flag", async () => {
    await svc.dismiss("ws-1", "f1");
    expect(client.request).toHaveBeenCalledWith("/workspaces/l-ws-1/flags/f1/dismiss", {
      method: "POST",
      passErrors: "training.",
    });
  });

  it("patches a correction in snake_case", async () => {
    await svc.updateCorrection("ws-1", "c1", { rule: "r", correctReply: "x", enabled: false });
    expect(client.request).toHaveBeenCalledWith("/workspaces/l-ws-1/corrections/c1", {
      method: "PATCH",
      body: { rule: "r", correct_reply: "x", enabled: false },
      passErrors: "training.",
    });
  });

  it("throws training.agent_off on writes when unlinked", async () => {
    prisma.workspace.findUnique.mockResolvedValue({ lWorkspaceId: null });
    await rejects(svc.flag("ws-1", VIEWER, { messageId: "m1" }), 409, "training.agent_off");
    await rejects(svc.train("ws-1", "f1", { correctReply: "x" }), 409, "training.agent_off");
    await rejects(svc.dismiss("ws-1", "f1"), 409, "training.agent_off");
    await rejects(svc.updateCorrection("ws-1", "c1", { enabled: true }), 409, "training.agent_off");
    expect(client.request).not.toHaveBeenCalled();
  });
});
