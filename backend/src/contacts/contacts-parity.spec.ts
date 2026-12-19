import { BadRequestException } from "@nestjs/common";
import { ContactsService } from "./contacts.service";
import { WORKFLOW_TRIGGER_EVENT } from "../workflows/workflow-events";
import { parseContactFilter, buildContactWhere } from "./contact-filter";
import { toTriggerContact } from "./trigger-contact";

/**
 * respond.io parity: contact writes route the lifecycle through the stage
 * service and fire contact_field_updated / contact_tag_updated triggers.
 */
describe("ContactsService — parity lifecycle + triggers", () => {
  const stored = {
    id: "c1",
    workspaceId: "ws1",
    name: "Sara Khan",
    firstName: "Sara",
    lastName: "Khan",
    email: null,
    phone: "0790",
    ownerId: null,
    marketingOptOut: false,
    notALead: false,
    createdAt: new Date("2026-01-01"),
    industry: "retail",
    lifecycle: "lead",
    source: "wa",
    value: null,
    lastSeen: "2m",
    tags: JSON.stringify(["VIP", "Old"]),
    convs: 0,
    blockedAt: null,
    lifecycleChangedAt: null,
  };
  let prisma: any;
  let lifecycle: { resolveStageKey: jest.Mock; setContactLifecycle: jest.Mock };
  let events: { emit: jest.Mock };
  let svc: ContactsService;

  beforeEach(() => {
    prisma = {
      contact: {
        findFirst: jest.fn().mockResolvedValue(stored),
        findMany: jest.fn().mockResolvedValue([{ ...stored, fieldValues: [{ value: "Amman", def: { key: "city", archivedAt: null } }] }]),
        // Like Prisma: undefined means "leave unchanged".
        update: jest.fn().mockImplementation(async ({ data }) => ({
          ...stored,
          ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)),
        })),
        create: jest.fn().mockImplementation(async ({ data }) => ({ ...stored, id: "c2", ...data })),
      },
      workspaceMember: { findFirst: jest.fn().mockResolvedValue({ id: "m1" }) },
    };
    lifecycle = {
      resolveStageKey: jest.fn(async (_ws: string, raw: string | null) => (raw ? String(raw).toLowerCase() : null)),
      setContactLifecycle: jest.fn(async (_ws, _id, to) => ({ changed: true, from: "lead", to })),
    };
    events = { emit: jest.fn() };
    svc = new ContactsService(prisma, {} as never, events as never, undefined, undefined, lifecycle as never);
  });

  const triggers = (type: string) =>
    events.emit.mock.calls.filter(([n, e]) => n === WORKFLOW_TRIGGER_EVENT && e.triggerType === type).map(([, e]) => e.payload);

  it("update routes lifecycle through setContactLifecycle with the actor", async () => {
    const res = await svc.update("ws1", "c1", { lifecycle: "Customer" }, { actor: { type: "user", id: "u1" } });
    expect(lifecycle.resolveStageKey).toHaveBeenCalledWith("ws1", "Customer");
    expect(prisma.contact.update.mock.calls[0][0].data.lifecycle).toBeUndefined();
    expect(lifecycle.setContactLifecycle).toHaveBeenCalledWith("ws1", "c1", "customer", { type: "user", id: "u1" }, {
      conversationId: null,
      emitTrigger: true,
    });
    expect(res.lifecycle).toBe("customer");
  });

  it("an unknown stage fails before anything is written", async () => {
    lifecycle.resolveStageKey.mockRejectedValue(new BadRequestException("Unknown lifecycle stage"));
    await expect(svc.update("ws1", "c1", { lifecycle: "vip" })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.contact.update).not.toHaveBeenCalled();
    await expect(svc.create("ws1", { name: "A", industry: "i", lifecycle: "vip", source: "s" })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.contact.create).not.toHaveBeenCalled();
  });

  it("create sets the lifecycle through the stage service (history + trigger) then fires contact_created", async () => {
    const res = await svc.create("ws1", { name: "Ali", industry: "i", lifecycle: "Lead", source: "s" }, { actor: { type: "ai" } });
    expect(prisma.contact.create.mock.calls[0][0].data.lifecycle).toBe("");
    expect(lifecycle.setContactLifecycle).toHaveBeenCalledWith("ws1", "c2", "lead", { type: "ai" }, { conversationId: null, emitTrigger: true });
    expect(res.lifecycle).toBe("lead");
    expect(triggers("contact_created")[0].contact).toMatchObject({ id: "c2", lifecycle: "lead", fields: {} });
  });

  it("emitTriggers:false (imports) suppresses every trigger", async () => {
    await svc.create("ws1", { name: "Ali", industry: "i", lifecycle: "lead", source: "s" }, { emitTriggers: false });
    expect(lifecycle.setContactLifecycle.mock.calls[0][4]).toEqual({ conversationId: null, emitTrigger: false });
    await svc.update("ws1", "c1", { name: "Other Name", tags: ["New"] }, { emitTriggers: false });
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("fires contact_field_updated for each changed standard field", async () => {
    await svc.update("ws1", "c1", { firstName: "Lina", phone: "0791" });
    const fields = triggers("contact_field_updated");
    expect(fields.map((p) => p.field).sort()).toEqual(["firstName", "name", "phone"]);
    const phone = fields.find((p) => p.field === "phone");
    expect(phone).toMatchObject({ value: "0791", oldValue: "0790" });
    expect(phone.contact).toMatchObject({ id: "c1", fields: { city: "Amman" } });
  });

  it("fires contact_tag_updated per added and removed tag", async () => {
    await svc.update("ws1", "c1", { tags: ["VIP", "New"] });
    const tags = triggers("contact_tag_updated").map((p) => [p.tag, p.action]);
    expect(tags).toEqual([
      ["New", "added"],
      ["Old", "removed"],
    ]);
  });

  it("no trigger when nothing tracked changed", async () => {
    await svc.update("ws1", "c1", { industry: "food" });
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("without the stage service the legacy direct write still works", async () => {
    const legacy = new ContactsService(prisma, {} as never);
    await legacy.update("ws1", "c1", { lifecycle: "Customer" });
    expect(prisma.contact.update.mock.calls[0][0].data.lifecycle).toBe("customer");
  });

  it("the contact shape exposes blockedAt", async () => {
    const at = new Date("2026-12-01");
    prisma.contact.findFirst.mockResolvedValue({ ...stored, blockedAt: at });
    expect((await svc.get("ws1", "c1")).blockedAt).toBe(at);
  });
});

describe("contact filter — blocked", () => {
  const deps = { prisma: {} as never, segments: { resolveContactWhere: jest.fn() } };
  it("parses only/exclude/include and builds the where", async () => {
    expect(parseContactFilter({ blocked: "only" }).blocked).toBe("only");
    expect(parseContactFilter({ blocked: "include" }).blocked).toBeUndefined();
    expect(() => parseContactFilter({ blocked: "maybe" })).toThrow(BadRequestException);
    expect((await buildContactWhere("ws1", { blocked: "only" }, deps)).blockedAt).toEqual({ not: null });
    expect((await buildContactWhere("ws1", { blocked: "exclude" }, deps)).blockedAt).toBeNull();
    expect("blockedAt" in (await buildContactWhere("ws1", {}, deps))).toBe(false);
  });
});

describe("toTriggerContact", () => {
  it("maps custom field values by key and skips archived defs", () => {
    const c = toTriggerContact({
      id: "c1", name: "Sara", firstName: "Sara", lastName: null, phone: null, email: "s@x.io",
      lifecycle: "", tags: "not json", ownerId: null, blockedAt: new Date(),
      fieldValues: [
        { value: "Amman", def: { key: "city", archivedAt: null } },
        { value: 1, def: { key: "old", archivedAt: new Date() } },
      ],
    });
    expect(c).toMatchObject({ id: "c1", lifecycle: null, tags: [], blocked: true, fields: { city: "Amman" } });
  });
});
