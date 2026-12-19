import { TagsService } from "./tags.module";
import { WORKFLOW_TRIGGER_EVENT } from "../workflows/workflow-events";

/** respond.io parity: contact_tag_updated per contact per tag really added/removed. */
describe("TagsService.assign — contact_tag_updated", () => {
  const build = (rawReturns: Array<{ id: string }[]>) => {
    const tx = {
      $queryRaw: jest.fn(),
      contact: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    for (const r of rawReturns) tx.$queryRaw.mockResolvedValueOnce(r);
    const prisma: any = {
      contact: {
        findMany: jest.fn(async (args: any) =>
          args.select?.fieldValues
            ? args.where.id.in.map((id: string) => ({
                id, name: id, firstName: null, lastName: null, phone: null, email: null,
                lifecycle: "lead", tags: "[]", ownerId: null, blockedAt: null, fieldValues: [],
              }))
            : [
                { id: "a", tags: "[\"Old\"]" },
                { id: "b", tags: "[]" },
                { id: "m", tags: "{bad" },
              ].filter((r) => args.where.id.in.includes(r.id)),
        ),
      },
      tag: {
        findFirst: jest.fn().mockResolvedValue({ id: "t", name: "VIP" }),
        create: jest.fn(),
      },
      $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)),
    };
    const events = { emit: jest.fn() };
    const svc = new TagsService(prisma, undefined, events as never);
    return { svc, events };
  };
  const payloads = (events: { emit: jest.Mock }) =>
    events.emit.mock.calls
      .filter(([n, e]) => n === WORKFLOW_TRIGGER_EVENT && e.triggerType === "contact_tag_updated")
      .map(([, e]) => [e.payload.contact.id, e.payload.tag, e.payload.action]);

  it("emits one trigger per changed contact and tag (malformed rows reset count as added)", async () => {
    // remove "Old" → a changed; add "VIP" → a, b changed.
    const { svc, events } = build([[{ id: "a" }], [{ id: "a" }, { id: "b" }]]);
    const res = await svc.assign("ws1", { contactIds: ["a", "b", "m"], add: ["VIP"], remove: ["Old"] });
    expect(res.contactsUpdated).toBe(3);
    expect(payloads(events)).toEqual([
      ["a", "Old", "removed"],
      ["a", "VIP", "added"],
      ["b", "VIP", "added"],
      ["m", "VIP", "added"],
    ]);
  });

  it("emits nothing for contacts that already had the tag", async () => {
    const { svc, events } = build([[]]);
    await svc.assign("ws1", { contactIds: ["a", "b"], add: ["VIP"] });
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("emitTriggers:false (imports) emits nothing", async () => {
    const { svc, events } = build([[{ id: "a" }]]);
    await svc.assign("ws1", { contactIds: ["a", "b"], add: ["VIP"] }, { emitTriggers: false });
    expect(events.emit).not.toHaveBeenCalled();
  });
});
