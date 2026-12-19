/**
 * Lifecycle stages + contact lifecycle + blocking against a REAL migrated
 * Postgres. Skipped unless PARITY_TEST_DATABASE_URL is set (e.g. the local
 * parity_test database); never runs against the app database.
 */
import { PrismaService } from "../prisma/prisma.service";
import { ConversationEventsService } from "../conversation-events/conversation-events.service";
import { seedParityDefaults } from "../workspaces/workspace-defaults";
import { LifecycleStagesService } from "./lifecycle-stages.service";

const url = process.env.PARITY_TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

d("LifecycleStagesService against Postgres", () => {
  let prisma: PrismaService;
  let svc: LifecycleStagesService;
  const emitted: unknown[] = [];
  const tag = `zz-lc-${Date.now().toString(36)}`;
  let ws = "";
  let contactId = "";
  let convId = "";
  let userId = "";

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    prisma = new PrismaService();
    svc = new LifecycleStagesService(prisma, new ConversationEventsService(prisma), { emit: (_n: string, e: unknown) => emitted.push(e) } as never);
    ws = (await prisma.raw.workspace.create({ data: { name: `LC ${tag}`, slug: tag } })).id;
    userId = (await prisma.raw.user.create({ data: { email: `${tag}@parity.invalid`, name: "Noor", initials: "NO", color: "150" } })).id;
    await seedParityDefaults(prisma.raw as never, ws);
    contactId = (
      await prisma.raw.contact.create({
        data: { workspaceId: ws, name: "Sara", industry: "—", lifecycle: "lead", source: "whatsapp", lastSeen: "now" },
      })
    ).id;
    convId = (
      await prisma.raw.conversation.create({
        data: {
          workspaceId: ws, contactId, lastAt: "now", lastFrom: "them", preview: "hi", channel: "whatsapp",
          status: "human", intent: "—", confidence: 0,
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.raw.workspace.deleteMany({ where: { id: ws } });
      await prisma.raw.user.deleteMany({ where: { id: userId } });
      await prisma.onModuleDestroy();
    }
  });

  it("seeds the defaults once (idempotent)", async () => {
    await seedParityDefaults(prisma.raw as never, ws);
    const stages = await svc.listStages(ws);
    expect(stages.map((s) => s.key)).toEqual(["lead", "hot_lead", "customer", "churned"]);
    expect(stages.filter((s) => s.isDefault).map((s) => s.key)).toEqual(["lead"]);
    expect(await prisma.raw.closingCategory.count({ where: { workspaceId: ws } })).toBe(4);
  });

  it("creates, renames, re-defaults, reorders and archives stages", async () => {
    const s = await svc.create(ws, { name: "دفع", emoji: "💳", description: "Paid deposit" });
    expect(s.key).toBe("dfa");
    await svc.update(ws, s.id, { name: "Payment", isWon: true });
    await svc.update(ws, s.id, { isDefault: true });
    const after = await svc.list(ws);
    expect(after.filter((x) => x.isDefault).map((x) => x.key)).toEqual(["dfa"]);
    expect(after.filter((x) => x.isWon).map((x) => x.key)).toEqual(["dfa"]);
    await svc.reorder(ws, ["dfa", "lead"]);
    expect((await svc.listStages(ws))[0].key).toBe("dfa");
    await svc.update(ws, (await svc.list(ws)).find((x) => x.key === "lead")!.id, { isDefault: true });
    const archived = await svc.archive(ws, s.id);
    expect(archived.archived).toBe(true);
    expect((await svc.listStages(ws)).map((x) => x.key)).not.toContain("dfa");
  });

  it("setContactLifecycle writes the contact, history, the timeline event and the trigger", async () => {
    emitted.length = 0;
    const res = await svc.setContactLifecycle(ws, contactId, "hot_lead", { type: "user", id: userId });
    expect(res).toEqual({ changed: true, from: "lead", to: "hot_lead" });
    const c = await prisma.raw.contact.findUnique({ where: { id: contactId } });
    expect(c?.lifecycle).toBe("hot_lead");
    expect(c?.lifecycleChangedAt).toBeInstanceOf(Date);
    const hist = await svc.history(ws, contactId);
    expect(hist[0]).toMatchObject({ from: "lead", to: "hot_lead", toName: "Hot Lead", actor: { type: "user", name: "Noor" }, conversationId: convId });
    const ev = await prisma.raw.conversationEvent.findMany({ where: { conversationId: convId, type: "lifecycle_changed" } });
    expect(ev).toHaveLength(1);
    expect(ev[0].data).toMatchObject({ from: "lead", to: "hot_lead", toName: "Hot Lead" });
    expect(emitted).toHaveLength(1);
    expect(await svc.setContactLifecycle(ws, contactId, "Hot Lead", { type: "ai" })).toMatchObject({ changed: false });
  });

  it("block cancels running workflow runs; unblock clears", async () => {
    const wf = await prisma.raw.workflow.create({ data: { workspaceId: ws, name: "WF", triggerType: "manual" } });
    await prisma.raw.workflowRun.create({ data: { workspaceId: ws, workflowId: wf.id, status: "waiting", contactId } });
    await prisma.raw.workflowRun.create({ data: { workspaceId: ws, workflowId: wf.id, status: "completed", contactId } });
    const res = await svc.block(ws, contactId, { type: "user", id: userId });
    expect(res).toMatchObject({ blocked: true, cancelledRuns: 1 });
    expect(await svc.isBlocked(ws, contactId)).toBe(true);
    const runs = await prisma.raw.workflowRun.findMany({ where: { contactId }, orderBy: { startedAt: "asc" } });
    expect(runs.map((r) => [r.status, r.endReason])).toEqual([
      ["cancelled", "blocked"],
      ["completed", null],
    ]);
    await svc.unblock(ws, contactId, { type: "user", id: userId });
    expect(await svc.isBlocked(ws, contactId)).toBe(false);
    const types = (await prisma.raw.conversationEvent.findMany({ where: { conversationId: convId } })).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(["blocked", "unblocked"]));
  });
});
