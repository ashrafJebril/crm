import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { WORKFLOW_TRIGGER_EVENT } from "../workflows/workflow-events";
import { LifecycleStagesService, matchStageKey, sortStages } from "./lifecycle-stages.service";

const WS = "ws1";

function stage(over: Record<string, unknown> = {}) {
  return {
    id: `id-${over.key ?? "lead"}`,
    workspaceId: WS,
    key: "lead",
    name: "New Lead",
    emoji: "🆕",
    description: null,
    position: 0,
    kind: "active",
    isDefault: false,
    isWon: false,
    archivedAt: null,
    ...over,
  };
}

const DEFAULTS = () => [
  stage({ key: "lead", name: "New Lead", position: 0, isDefault: true }),
  stage({ key: "hot_lead", name: "Hot Lead", position: 1 }),
  stage({ key: "customer", name: "Customer", position: 2, isWon: true }),
  stage({ key: "churned", name: "Churned", position: 3, kind: "lost" }),
];

function build(stages = DEFAULTS()) {
  const prisma: any = {
    lifecycleStage: {
      findMany: jest.fn(async ({ where }: any) =>
        stages.filter((s) => (where.archivedAt === null ? !s.archivedAt : true)),
      ),
      findFirst: jest.fn(async ({ where }: any) => {
        if (where.id) return stages.find((s) => s.id === where.id) ?? null;
        if (where.isDefault) return stages.find((s) => s.isDefault && !s.archivedAt) ?? null;
        if (where.name) {
          const n = where.name.equals.toLowerCase();
          return stages.find((s) => s.id !== where.id?.not && !s.archivedAt && s.name.toLowerCase() === n && s.id !== where.id) ?? null;
        }
        return null;
      }),
      create: jest.fn(async ({ data }: any) => {
        const row = stage({ ...data, id: `id-${data.key}` });
        stages.push(row);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let n = 0;
        for (const s of stages) {
          if (where.id && typeof where.id === "string" && s.id !== where.id) continue;
          if (where.id?.not && s.id === where.id.not) continue;
          if (where.key && s.key !== where.key) continue;
          if (where.isDefault !== undefined && s.isDefault !== where.isDefault) continue;
          if (where.isWon !== undefined && s.isWon !== where.isWon) continue;
          Object.assign(s, data);
          n++;
        }
        return { count: n };
      }),
    },
    contact: {
      findFirst: jest.fn().mockResolvedValue({ id: "c1", lifecycle: "lead", lastAdReferralId: "ar1", blockedAt: null }),
      findMany: jest.fn().mockResolvedValue([
        {
          id: "c1", name: "Sara", firstName: "Sara", lastName: null, phone: "+962", email: null,
          lifecycle: "hot_lead", tags: "[\"VIP\"]", ownerId: null, blockedAt: null,
          fieldValues: [{ value: "Amman", def: { key: "city", archivedAt: null } }],
        },
      ]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(4),
    },
    contactLifecycleHistory: {
      create: jest.fn(async (a: any) => ({ id: "h1", ...a.data })),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    conversation: { findFirst: jest.fn().mockResolvedValue({ id: "conv1", channel: "whatsapp", channelId: "ch1" }) },
    workflowRun: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    user: { findMany: jest.fn().mockResolvedValue([{ id: "u1", name: "Noor" }]) },
    $transaction: jest.fn(async (ops: unknown[]) => Promise.all(ops)),
  };
  const convEvents = { record: jest.fn().mockResolvedValue({ id: "e1" }) };
  const events = { emit: jest.fn() };
  const svc = new LifecycleStagesService(prisma, convEvents as never, events as never);
  return { prisma, convEvents, events, svc, stages };
}

describe("lifecycle stage helpers", () => {
  it("sorts active stages before lost ones, each by position", () => {
    const rows = [
      { key: "x", kind: "lost", position: 0 },
      { key: "b", kind: "active", position: 2 },
      { key: "a", kind: "active", position: 1 },
    ];
    expect(sortStages(rows).map((r) => r.key)).toEqual(["a", "b", "x"]);
  });

  it("matches a key exactly, by legacy casing, or by stage name", () => {
    const stages = DEFAULTS();
    expect(matchStageKey(stages, "hot_lead")).toBe("hot_lead");
    expect(matchStageKey(stages, "Lead")).toBe("lead");
    expect(matchStageKey(stages, "hot lead")).toBe("hot_lead");
    expect(matchStageKey(stages, "nope")).toBeNull();
    expect(matchStageKey(stages, "  ")).toBeNull();
  });
});

describe("LifecycleStagesService — stages", () => {
  it("lists live stages active-first and exposes the contract shape", async () => {
    const { svc } = build();
    const list = await svc.listStages(WS);
    expect(list.map((s) => s.key)).toEqual(["lead", "hot_lead", "customer", "churned"]);
    expect(list[0]).toMatchObject({ key: "lead", name: "New Lead", kind: "active", isDefault: true, isWon: false, emoji: "🆕" });
  });

  it("creates a stage with a latin key generated from an Arabic name", async () => {
    const { svc, prisma } = build();
    const s = await svc.create(WS, { name: "دفع" });
    expect(s.key).toBe("dfa");
    expect(prisma.lifecycleStage.create.mock.calls[0][0].data).toMatchObject({ position: 4, isDefault: false, kind: "active" });
  });

  it("keeps generated keys unique and rejects a taken or malformed explicit key", async () => {
    const { svc } = build();
    expect((await svc.create(WS, { name: "Lead!" , kind: "active" })).key).toBe("lead_2");
    await expect(svc.create(WS, { name: "Paid", key: "customer" })).rejects.toBeInstanceOf(ConflictException);
    await expect(svc.create(WS, { name: "Paid", key: "Paid Now" })).rejects.toBeInstanceOf(BadRequestException);
    expect((await svc.create(WS, { name: "Paid", key: "paid" })).key).toBe("paid");
  });

  it("rejects a duplicate stage name", async () => {
    const { svc } = build();
    await expect(svc.create(WS, { name: "hot lead" })).rejects.toBeInstanceOf(ConflictException);
  });

  it("makes the first active stage of an empty workspace the default", async () => {
    const { svc } = build([]);
    const s = await svc.create(WS, { name: "Prospect" });
    expect(s.isDefault).toBe(true);
    const lost = await svc.create(WS, { name: "Lost", kind: "lost" });
    expect(lost.isDefault).toBe(false);
  });

  it("set default moves the marker (exactly one default)", async () => {
    const { svc, stages } = build();
    await svc.update(WS, "id-hot_lead", { isDefault: true });
    expect(stages.filter((s) => s.isDefault).map((s) => s.key)).toEqual(["hot_lead"]);
  });

  it("refuses to unset the default, to make a lost stage default or won", async () => {
    const { svc } = build();
    await expect(svc.update(WS, "id-lead", { isDefault: false })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update(WS, "id-churned", { isDefault: true })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update(WS, "id-churned", { isWon: true })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update(WS, "id-lead", { kind: "lost" })).rejects.toBeInstanceOf(BadRequestException);
  });

  it("set won keeps at most one won stage; moving it to lost drops the marker", async () => {
    const { svc, stages } = build();
    await svc.update(WS, "id-hot_lead", { isWon: true });
    expect(stages.filter((s) => s.isWon).map((s) => s.key)).toEqual(["hot_lead"]);
    await svc.update(WS, "id-hot_lead", { kind: "lost" });
    expect(stages.find((s) => s.key === "hot_lead")).toMatchObject({ kind: "lost", isWon: false });
  });

  it("archives a stage (keeps contacts) but never the default", async () => {
    const { svc, stages } = build();
    await expect(svc.archive(WS, "id-lead")).rejects.toBeInstanceOf(BadRequestException);
    const res = await svc.archive(WS, "id-customer");
    expect(res).toMatchObject({ archived: true, isWon: false, contacts: 4 });
    expect(stages.find((s) => s.key === "customer")?.archivedAt).toBeInstanceOf(Date);
    expect((await svc.listStages(WS)).map((s) => s.key)).not.toContain("customer");
  });

  it("restores an archived stage with archived:false", async () => {
    const { svc, stages } = build();
    await svc.archive(WS, "id-customer");
    await svc.update(WS, "id-customer", { archived: false });
    expect(stages.find((s) => s.key === "customer")?.archivedAt).toBeNull();
  });

  it("reorders by keys; unknown keys are a 400", async () => {
    const { svc, stages } = build();
    await svc.reorder(WS, ["customer", "lead"]);
    const pos = Object.fromEntries(stages.map((s) => [s.key, s.position]));
    expect(pos).toEqual({ customer: 0, lead: 1, hot_lead: 2, churned: 3 });
    await expect(svc.reorder(WS, ["ghost"])).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.reorder(WS, ["lead", "lead"])).rejects.toBeInstanceOf(BadRequestException);
  });

  it("404s on a stage of another workspace", async () => {
    const { svc } = build();
    await expect(svc.update(WS, "nope", { name: "x" })).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe("LifecycleStagesService.setContactLifecycle", () => {
  it("updates the contact, writes history, records the timeline event and emits the trigger", async () => {
    const { svc, prisma, convEvents, events } = build();
    const res = await svc.setContactLifecycle(WS, "c1", "hot_lead", { type: "user", id: "u1" });
    expect(res).toEqual({ changed: true, from: "lead", to: "hot_lead" });

    const upd = prisma.contact.updateMany.mock.calls[0][0];
    expect(upd.where).toEqual({ id: "c1", workspaceId: WS });
    expect(upd.data.lifecycle).toBe("hot_lead");
    expect(upd.data.lifecycleChangedAt).toBeInstanceOf(Date);

    expect(prisma.contactLifecycleHistory.create.mock.calls[0][0].data).toMatchObject({
      workspaceId: WS,
      contactId: "c1",
      fromKey: "lead",
      toKey: "hot_lead",
      actorType: "user",
      actorId: "u1",
      conversationId: "conv1",
      adReferralId: "ar1",
    });
    expect(convEvents.record).toHaveBeenCalledWith({
      workspaceId: WS,
      conversationId: "conv1",
      contactId: "c1",
      type: "lifecycle_changed",
      actor: { type: "user", id: "u1" },
      data: { from: "lead", to: "hot_lead", fromName: "New Lead", toName: "Hot Lead" },
    });
    expect(events.emit).toHaveBeenCalledTimes(1);
    const [name, evt] = events.emit.mock.calls[0];
    expect(name).toBe(WORKFLOW_TRIGGER_EVENT);
    expect(evt).toMatchObject({
      workspaceId: WS,
      triggerType: "lifecycle_updated",
      payload: {
        from: "lead",
        to: "hot_lead",
        contact: { id: "c1", lifecycle: "hot_lead", fields: { city: "Amman" }, tags: ["VIP"] },
        conversation: { id: "conv1", channel: "whatsapp" },
      },
    });
  });

  it("uses the given conversation instead of the latest", async () => {
    const { svc, prisma } = build();
    await svc.setContactLifecycle(WS, "c1", "customer", { type: "ai" }, { conversationId: "conv9" });
    expect(prisma.conversation.findFirst.mock.calls[0][0].where).toEqual({ id: "conv9", workspaceId: WS });
  });

  it("is a no-op when unchanged (no history, event or trigger)", async () => {
    const { svc, prisma, convEvents, events } = build();
    expect(await svc.setContactLifecycle(WS, "c1", "lead", { type: "user" })).toEqual({ changed: false, from: "lead", to: "lead" });
    expect(await svc.setContactLifecycle(WS, "c1", "Lead", { type: "user" })).toMatchObject({ changed: false });
    expect(prisma.contactLifecycleHistory.create).not.toHaveBeenCalled();
    expect(convEvents.record).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("normalises a legacy capitalised value without history", async () => {
    const { svc, prisma } = build();
    prisma.contact.findFirst.mockResolvedValue({ id: "c1", lifecycle: "Lead", lastAdReferralId: null });
    expect(await svc.setContactLifecycle(WS, "c1", "lead", { type: "user" })).toMatchObject({ changed: false, to: "lead" });
    expect(prisma.contact.updateMany.mock.calls[0][0].data).toEqual({ lifecycle: "lead" });
    expect(prisma.contactLifecycleHistory.create).not.toHaveBeenCalled();
  });

  it("clears the lifecycle with null", async () => {
    const { svc, prisma } = build();
    const res = await svc.setContactLifecycle(WS, "c1", null, { type: "workflow", id: "wf1" });
    expect(res).toEqual({ changed: true, from: "lead", to: null });
    expect(prisma.contact.updateMany.mock.calls[0][0].data.lifecycle).toBe("");
    expect(prisma.contactLifecycleHistory.create.mock.calls[0][0].data).toMatchObject({ toKey: null, actorType: "workflow", actorId: "wf1" });
  });

  it("rejects an unknown or archived stage", async () => {
    const { svc, stages } = build();
    await expect(svc.setContactLifecycle(WS, "c1", "vip", { type: "user" })).rejects.toBeInstanceOf(BadRequestException);
    stages.find((s) => s.key === "customer")!.archivedAt = new Date() as never;
    await expect(svc.setContactLifecycle(WS, "c1", "customer", { type: "user" })).rejects.toBeInstanceOf(BadRequestException);
  });

  it("404s on a contact of another workspace", async () => {
    const { svc, prisma } = build();
    prisma.contact.findFirst.mockResolvedValue(null);
    await expect(svc.setContactLifecycle(WS, "cX", "lead", { type: "user" })).rejects.toBeInstanceOf(NotFoundException);
  });

  it("emitTrigger:false writes history but fires no workflow trigger", async () => {
    const { svc, prisma, events } = build();
    await svc.setContactLifecycle(WS, "c1", "customer", { type: "user" }, { emitTrigger: false });
    expect(prisma.contactLifecycleHistory.create).toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("an import actor writes history only (no timeline event, no trigger)", async () => {
    const { svc, prisma, convEvents, events } = build();
    await svc.setContactLifecycle(WS, "c1", "customer", { type: "import" });
    expect(prisma.contactLifecycleHistory.create.mock.calls[0][0].data.actorType).toBe("import");
    expect(convEvents.record).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("without a conversation still writes history and emits (conversation null)", async () => {
    const { svc, prisma, convEvents, events } = build();
    prisma.conversation.findFirst.mockResolvedValue(null);
    await svc.setContactLifecycle(WS, "c1", "customer", { type: "api" });
    expect(convEvents.record).not.toHaveBeenCalled();
    expect(events.emit.mock.calls[0][1].payload.conversation).toBeNull();
  });

  it("createMissing creates an unknown stage for integration sync", async () => {
    const { svc, prisma } = build();
    const res = await svc.setContactLifecycle(WS, "c1", "blocked", { type: "system" }, { createMissing: true });
    expect(res.to).toBe("blocked");
    expect(prisma.lifecycleStage.create.mock.calls[0][0].data).toMatchObject({ key: "blocked", name: "Blocked", kind: "lost" });
  });

  it("resolveStageKey maps names/legacy values and 400s on unknown", async () => {
    const { svc } = build();
    expect(await svc.resolveStageKey(WS, "Customer")).toBe("customer");
    expect(await svc.resolveStageKey(WS, "")).toBeNull();
    await expect(svc.resolveStageKey(WS, "vip")).rejects.toBeInstanceOf(BadRequestException);
  });

  it("recordBulkChanges writes import history rows and skips no-ops", async () => {
    const { svc, prisma, events } = build();
    const n = await svc.recordBulkChanges(
      WS,
      [
        { contactId: "a", from: null, to: "lead" },
        { contactId: "b", from: "lead", to: "lead" },
      ],
      { type: "import" },
    );
    expect(n).toBe(1);
    expect(prisma.contactLifecycleHistory.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ contactId: "a", fromKey: null, toKey: "lead", actorType: "import" }),
    ]);
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("history lists changes newest first with stage names and the user's name", async () => {
    const { svc, prisma } = build();
    prisma.contactLifecycleHistory.findMany.mockResolvedValue([
      { id: "h1", fromKey: "lead", toKey: "customer", actorType: "user", actorId: "u1", conversationId: "conv1", adReferralId: null, createdAt: new Date("2026-12-19T10:00:00Z") },
    ]);
    const rows = await svc.history(WS, "c1");
    expect(rows).toEqual([
      {
        id: "h1", from: "lead", to: "customer", fromName: "New Lead", toName: "Customer", fromEmoji: "🆕", toEmoji: "🆕",
        actor: { type: "user", id: "u1", name: "Noor" }, conversationId: "conv1", adReferralId: null, at: "2026-12-19T10:00:00.000Z",
      },
    ]);
    expect(prisma.contactLifecycleHistory.findMany.mock.calls[0][0]).toMatchObject({ where: { workspaceId: WS, contactId: "c1" }, orderBy: { createdAt: "desc" } });
  });
});

describe("LifecycleStagesService — blocking", () => {
  it("block sets blockedAt/blockedById, cancels running/waiting runs and records the event", async () => {
    const { svc, prisma, convEvents } = build();
    const res = await svc.block(WS, "c1", { type: "user", id: "u1" });
    expect(res).toMatchObject({ blocked: true, cancelledRuns: 2, changed: true });
    const upd = prisma.contact.updateMany.mock.calls[0][0];
    expect(upd.data.blockedById).toBe("u1");
    expect(upd.data.blockedAt).toBeInstanceOf(Date);
    const runs = prisma.workflowRun.updateMany.mock.calls[0][0];
    expect(runs.where).toEqual({ workspaceId: WS, contactId: "c1", status: { in: ["running", "waiting"] } });
    expect(runs.data).toMatchObject({ status: "cancelled", endReason: "blocked" });
    expect(runs.data.completedAt).toBeInstanceOf(Date);
    expect(convEvents.record).toHaveBeenCalledWith(
      expect.objectContaining({ type: "blocked", conversationId: "conv1", actor: { type: "user", id: "u1" } }),
    );
  });

  it("block is idempotent", async () => {
    const { svc, prisma } = build();
    prisma.contact.findFirst.mockResolvedValue({ id: "c1", blockedAt: new Date("2026-01-01") });
    expect(await svc.block(WS, "c1", { type: "user", id: "u1" })).toMatchObject({ changed: false, cancelledRuns: 0 });
    expect(prisma.workflowRun.updateMany).not.toHaveBeenCalled();
  });

  it("unblock clears the fields and records the event", async () => {
    const { svc, prisma, convEvents } = build();
    prisma.contact.findFirst.mockResolvedValue({ id: "c1", blockedAt: new Date() });
    expect(await svc.unblock(WS, "c1", { type: "user", id: "u1" })).toMatchObject({ blocked: false, changed: true });
    expect(prisma.contact.updateMany.mock.calls[0][0].data).toEqual({ blockedAt: null, blockedById: null });
    expect(convEvents.record).toHaveBeenCalledWith(expect.objectContaining({ type: "unblocked" }));
  });

  it("isBlocked reads blockedAt", async () => {
    const { svc, prisma } = build();
    prisma.contact.findFirst.mockResolvedValueOnce({ blockedAt: new Date() }).mockResolvedValueOnce({ blockedAt: null }).mockResolvedValueOnce(null);
    expect(await svc.isBlocked(WS, "c1")).toBe(true);
    expect(await svc.isBlocked(WS, "c1")).toBe(false);
    expect(await svc.isBlocked(WS, "cX")).toBe(false);
  });
});
