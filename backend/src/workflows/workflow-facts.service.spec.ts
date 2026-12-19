import { WorkflowFactsService } from "./workflow-facts.service";

describe("WorkflowFactsService (live data for conditions)", () => {
  const NOW = new Date("2026-12-19T12:00:00Z");
  let prisma: any;
  let svc: WorkflowFactsService;

  beforeEach(() => {
    prisma = {
      conversation: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ id: "v1", contactId: "c1", status: "human", assigneeId: "u1", channel: "whatsapp", snoozedUntil: null, lastIncomingAt: new Date("2026-12-19T11:00:00Z") })
          .mockResolvedValueOnce({ channel: "instagram" }),
      },
      message: { findFirst: jest.fn().mockResolvedValue({ createdAt: new Date("2026-12-19T10:00:00Z") }) },
      user: { findUnique: jest.fn().mockResolvedValue({ status: "online" }) },
      contact: {
        findFirst: jest.fn().mockResolvedValue({
          id: "c1",
          name: "Sara",
          email: "s@x.io",
          lifecycle: "customer",
          tags: '["vip","lead"]',
          fieldValues: [
            { value: "Amman", def: { key: "city", archivedAt: null } },
            { value: "old", def: { key: "gone", archivedAt: new Date() } },
          ],
        }),
      },
    };
    svc = new WorkflowFactsService(prisma);
  });

  it("loads the conversation, presence, message times, last channel and the contact with custom fields", async () => {
    const facts = await svc.load(
      "ws1",
      { contactId: "c1", conversationId: "v1" },
      { vars: {} },
      [
        { category: "assignee", operator: "equals", value: "online" },
        { category: "contact_field", field: "city", operator: "equals", value: "Amman" },
      ],
      NOW,
    );
    expect(facts.conversation).toEqual({
      status: "open",
      assigneeId: "u1",
      assigneeOnline: true,
      channel: "whatsapp",
      lastIncomingAt: new Date("2026-12-19T11:00:00Z"),
      lastOutgoingAt: new Date("2026-12-19T10:00:00Z"),
    });
    expect(facts.lastChannel).toBe("instagram");
    expect(facts.contact).toEqual({
      fields: expect.objectContaining({ city: "Amman", name: "Sara", email: "s@x.io", lifecycle: "customer" }),
      tags: ["vip", "lead"],
      lifecycle: "customer",
    });
    expect(facts.contact!.fields.gone).toBeUndefined();
    // the outgoing message lookup excludes the contact's own messages
    expect(prisma.message.findFirst.mock.calls[0][0].where).toMatchObject({ conversationId: "v1", from: { not: "them" } });
  });

  it("reads closed and snoozed statuses", async () => {
    prisma.conversation.findFirst = jest.fn().mockResolvedValue({ id: "v1", contactId: "c1", status: "resolved", assigneeId: null, channel: "whatsapp", snoozedUntil: null, lastIncomingAt: null });
    const closed = await svc.load("ws1", { contactId: "c1", conversationId: "v1" }, {}, [{ category: "conversation_status", operator: "equals", value: "closed" }], NOW);
    expect(closed.conversation!.status).toBe("closed");
    prisma.conversation.findFirst = jest.fn().mockResolvedValue({ id: "v1", contactId: "c1", status: "human", assigneeId: null, channel: "whatsapp", snoozedUntil: new Date("2026-12-20T00:00:00Z"), lastIncomingAt: null });
    const snoozed = await svc.load("ws1", { contactId: "c1", conversationId: "v1" }, {}, [{ category: "conversation_status", operator: "equals", value: "snoozed" }], NOW);
    expect(snoozed.conversation!.status).toBe("snoozed");
  });

  it("skips lookups the conditions don't need", async () => {
    const facts = await svc.load("ws1", { contactId: "c1", conversationId: "v1" }, { vars: { a: 1 } }, [{ category: "variable", field: "vars.a", operator: "exists" }], NOW);
    expect(prisma.conversation.findFirst).not.toHaveBeenCalled();
    expect(prisma.contact.findFirst).not.toHaveBeenCalled();
    expect(facts.context).toEqual({ vars: { a: 1 } });
  });
});
