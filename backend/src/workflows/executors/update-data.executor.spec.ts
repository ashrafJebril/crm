// backend/src/workflows/executors/update-data.executor.spec.ts
import { UpdateDataExecutor } from "./update-data.executor";

describe("UpdateDataExecutor", () => {
  let contacts: { get: jest.Mock; update: jest.Mock };
  let tickets: { moveTicket: jest.Mock };
  let executor: UpdateDataExecutor;

  beforeEach(() => {
    contacts = {
      get: jest.fn().mockResolvedValue({ id: "c1", tags: ["vip"] }),
      update: jest.fn().mockResolvedValue({ id: "c1" }),
    };
    tickets = { moveTicket: jest.fn().mockResolvedValue({ id: "t1", stageId: "st2" }) };
    executor = new UpdateDataExecutor(contacts as never, tickets as never);
  });

  const WF_ACTOR = expect.objectContaining({ actor: { type: "workflow", id: null } });
  const context = (extra: Record<string, unknown>) => ({ trigger: extra, steps: {} });

  it("adds a tag without duplicating an existing one", async () => {
    await executor.execute("ws1", { operation: "add_tag", tag: "vip" }, context({ contact: { id: "c1" } }));
    expect(contacts.update).toHaveBeenCalledWith("ws1", "c1", { tags: ["vip"] }, WF_ACTOR);
  });

  it("adds a new tag", async () => {
    await executor.execute("ws1", { operation: "add_tag", tag: "hot" }, context({ contact: { id: "c1" } }));
    expect(contacts.update).toHaveBeenCalledWith("ws1", "c1", { tags: ["vip", "hot"] }, WF_ACTOR);
  });

  it("removes a tag", async () => {
    await executor.execute("ws1", { operation: "remove_tag", tag: "vip" }, context({ contact: { id: "c1" } }));
    expect(contacts.update).toHaveBeenCalledWith("ws1", "c1", { tags: [] }, WF_ACTOR);
  });

  it("moves a ticket's stage", async () => {
    const result = await executor.execute(
      "ws1",
      { operation: "move_ticket_stage", stageId: "st2" },
      context({ ticket: { id: "t1" } }),
    );
    expect(tickets.moveTicket).toHaveBeenCalledWith("ws1", "t1", { stageId: "st2" });
    expect(result).toEqual({ stageId: "st2" });
  });

  it("updates a contact field", async () => {
    await executor.execute(
      "ws1",
      { operation: "update_contact_field", field: "lifecycle", value: "customer" },
      context({ contact: { id: "c1" } }),
    );
    expect(contacts.update).toHaveBeenCalledWith("ws1", "c1", { lifecycle: "customer" }, WF_ACTOR);
  });

  it("throws when a contact operation has no contact in context", async () => {
    await expect(executor.execute("ws1", { operation: "add_tag", tag: "vip" }, context({}))).rejects.toThrow(
      /contact/,
    );
  });

  it("throws when move_ticket_stage has no ticket in context", async () => {
    await expect(
      executor.execute("ws1", { operation: "move_ticket_stage", stageId: "st2" }, context({})),
    ).rejects.toThrow(/ticket/);
  });
});

describe("UpdateDataExecutor — parity field updates", () => {
  let contacts: { get: jest.Mock; update: jest.Mock };
  let customFields: { setForContact: jest.Mock };
  let prisma: { customFieldDef: { findMany: jest.Mock } };
  let executor: UpdateDataExecutor;
  const ctx = { trigger: { contact: { id: "c1", name: "Sara" } }, steps: { s1: { answer: "Amman" } }, vars: { email: "s@x.io", vip: "yes", n: "٣" } };

  beforeEach(() => {
    contacts = { get: jest.fn().mockResolvedValue({ id: "c1", tags: [] }), update: jest.fn().mockResolvedValue({}) };
    customFields = { setForContact: jest.fn().mockResolvedValue([]) };
    prisma = {
      customFieldDef: {
        findMany: jest.fn().mockResolvedValue([
          { id: "d-city", key: "city", type: "text" },
          { id: "d-vip", key: "vip", type: "boolean" },
          { id: "d-n", key: "visits", type: "number" },
        ]),
      },
    };
    executor = new UpdateDataExecutor(contacts as never, { moveTicket: jest.fn() } as never, customFields as never, prisma as never);
  });

  it("resolves {{variables}} in values (the old step wrote the raw template)", async () => {
    const out = await executor.execute("ws1", { operation: "update_contact_field", field: "email", value: "{{vars.email}}" }, ctx, { workflowId: "wf1", conversationId: "v1" });
    expect(contacts.update).toHaveBeenCalledWith("ws1", "c1", { email: "s@x.io" }, { actor: { type: "workflow", id: "wf1" }, conversationId: "v1" });
    expect(out).toEqual({ email: "s@x.io" });
  });

  it("updates several standard and custom fields in one step", async () => {
    const out = await executor.execute(
      "ws1",
      {
        operation: "update_contact_field",
        fields: [
          { field: "name", value: "{{trigger.contact.name}} K" },
          { field: "custom:city", value: "{{steps.s1.answer}}" },
          { field: "vip", value: "{{vars.vip}}" },
          { field: "visits", value: "{{vars.n}}" },
        ],
      },
      ctx,
      { workflowId: "wf1" },
    );
    expect(contacts.update).toHaveBeenCalledWith("ws1", "c1", { name: "Sara K" }, expect.objectContaining({ actor: { type: "workflow", id: "wf1" } }));
    expect(prisma.customFieldDef.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ workspaceId: "ws1", key: { in: ["city", "vip", "visits"] } }) }));
    expect(customFields.setForContact).toHaveBeenCalledWith("ws1", "c1", { "d-city": "Amman", "d-vip": true, "d-n": "٣" });
    expect(out).toEqual({ name: "Sara K", city: "Amman", vip: true, visits: "٣" });
  });

  it("an empty resolved value clears a custom field", async () => {
    await executor.execute("ws1", { operation: "update_contact_field", fields: [{ field: "city", value: "{{vars.none}}" }] }, ctx);
    expect(customFields.setForContact).toHaveBeenCalledWith("ws1", "c1", { "d-city": null });
  });

  it("fails on an unknown custom field", async () => {
    await expect(executor.execute("ws1", { operation: "update_contact_field", fields: [{ field: "shoe_size", value: "42" }] }, ctx)).rejects.toThrow(/Unknown contact field "shoe_size"/);
  });

  it("uses the run's contact when the trigger payload has none", async () => {
    await executor.execute("ws1", { operation: "add_tag", tag: "{{vars.vip}}" }, { trigger: {}, steps: {}, vars: { vip: "gold" } }, { contactId: "c7", workflowId: "wf1" });
    expect(contacts.get).toHaveBeenCalledWith("ws1", "c7");
    expect(contacts.update).toHaveBeenCalledWith("ws1", "c7", { tags: ["gold"] }, expect.anything());
  });
});

describe("coerceCustomValue", () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { coerceCustomValue } = require("./update-data.executor");
  it.each([
    ["boolean", "نعم", true],
    ["boolean", "No", false],
    ["boolean", "maybe", "maybe"],
    ["date", "2026-12-19T10:00:00Z", "2026-12-19"],
    ["text", "  ", null],
    ["number", "12", "12"],
  ])("%s %s", (type, v, expected) => expect(coerceCustomValue(type, v)).toEqual(expected));
});
