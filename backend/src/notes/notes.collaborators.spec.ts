import { NotesService } from "./notes.service";
import { canOpenRecord } from "../notifications/record-access";

jest.mock("../notifications/record-access", () => ({ canOpenRecord: jest.fn() }));

/** respond.io parity: a member @mentioned in a conversation note becomes a collaborator. */
describe("NotesService mention → collaborator", () => {
  const canOpen = canOpenRecord as jest.Mock;
  let prisma: any;
  let collaborators: { addMentioned: jest.Mock };
  let order: string[];

  beforeEach(() => {
    order = [];
    prisma = {
      contact: { findFirst: jest.fn().mockResolvedValue({ id: "c1" }) },
      conversation: { findFirst: jest.fn().mockResolvedValue({ id: "cv1" }) },
      note: {
        findFirst: jest.fn().mockResolvedValue({ id: "n1", contactId: "c1", conversationId: "cv1", ticketId: null, authorUserId: "me", mentions: [] }),
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "n1", ...data })),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "n1", ...data })),
      },
      workspaceMember: { findMany: jest.fn().mockResolvedValue([{ userId: "u2" }]) },
      user: { findUnique: jest.fn().mockResolvedValue({ name: "Sara" }) },
    };
    collaborators = { addMentioned: jest.fn(async () => { order.push("collab"); return ["u2"]; }) };
    canOpen.mockReset().mockImplementation(async () => { order.push("access"); return true; });
  });

  const body = "please check @[Noor](user:u2) and @[Me](user:me)";

  it("adds mentioned members (not the author) before the mention access check", async () => {
    const svc = new NotesService(prisma, { notify: jest.fn() } as never, undefined, collaborators as never);
    await svc.create("ws", { contactId: "c1", conversationId: "cv1", body }, "me");
    expect(collaborators.addMentioned).toHaveBeenCalledWith("ws", "cv1", ["u2"], "me");
    expect(order[0]).toBe("collab");
  });

  it("an edit that adds a mention adds the collaborator too", async () => {
    const svc = new NotesService(prisma, { notify: jest.fn() } as never, undefined, collaborators as never);
    (svc as any).assertCanChange = jest.fn();
    await svc.update("ws", "n1", { body }, "me");
    expect(collaborators.addMentioned).toHaveBeenCalledWith("ws", "cv1", ["u2"], "me");
  });

  it("no conversation, no mentions, or no collaborators service → nothing", async () => {
    const svc = new NotesService(prisma, { notify: jest.fn() } as never, undefined, collaborators as never);
    await svc.create("ws", { contactId: "c1", body }, "me");
    await svc.create("ws", { contactId: "c1", conversationId: "cv1", body: "plain" }, "me");
    expect(collaborators.addMentioned).not.toHaveBeenCalled();
    const bare = new NotesService(prisma, { notify: jest.fn() } as never);
    await expect(bare.create("ws", { contactId: "c1", conversationId: "cv1", body }, "me")).resolves.toBeDefined();
  });
});
