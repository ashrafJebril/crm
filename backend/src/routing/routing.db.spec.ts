/**
 * respond.io parity (parity:routing) against a real Postgres: the reopen
 * trigger + onInbound detection, the auto-close claim under concurrent
 * sweeps, and collaborator visibility (Prisma filter and raw-SQL scope).
 * Skipped unless PARITY_TEST_DATABASE_URL points at a migrated, disposable
 * database (e.g. postgresql://aram:aram@localhost:5440/parity_test). Each run
 * works in its own workspace and deletes it afterwards (no TRUNCATE: other
 * suites share the database).
 */
import { Prisma } from "@prisma/client";
import { conversationScopeSql } from "../insights/insights-scope";
import { visibleConversationWhere } from "../permissions/visibility";
import { PrismaService } from "../prisma/prisma.service";
import { ConversationStateService } from "./conversation-state.service";

const url = process.env.PARITY_TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

d("parity:routing against Postgres", () => {
  let prisma: PrismaService;
  let svc: ConversationStateService;
  let wsId: string;
  let contactId: string;
  const users: string[] = [];
  const tag = Math.random().toString(36).slice(2, 10);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    prisma = new PrismaService();
    const timeline = { record: jest.fn() };
    svc = new ConversationStateService(prisma, timeline as never, { emit: jest.fn() } as never);
    const ws = await prisma.raw.workspace.create({ data: { name: "Routing", slug: `routing-${tag}` } });
    wsId = ws.id;
    const contact = await prisma.raw.contact.create({
      data: { workspaceId: wsId, name: "Lina", industry: "—", lifecycle: "lead", source: "whatsapp", lastSeen: "now" },
    });
    contactId = contact.id;
    for (const n of ["a", "b"]) {
      const u = await prisma.raw.user.create({
        data: { email: `${n}-${tag}@routing.test`, name: n, initials: n.toUpperCase(), color: "150" },
      });
      users.push(u.id);
    }
  });

  afterAll(async () => {
    await prisma.raw.workspace.delete({ where: { id: wsId } }).catch(() => undefined);
    await prisma.raw.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await prisma.onModuleDestroy();
  });

  const newConv = (over: Record<string, unknown> = {}) =>
    prisma.raw.conversation.create({
      data: {
        workspaceId: wsId,
        contactId,
        channel: "whatsapp",
        status: "human",
        lastAt: "now",
        lastFrom: "them",
        preview: "hi",
        intent: "—",
        confidence: 0,
        ...over,
      } as Prisma.ConversationUncheckedCreateInput,
    });

  it("a customer message after close: the DB trigger reopens, onInbound detects it once", async () => {
    const conv = await newConv();
    await svc.close(wsId, conv.id, { source: "user", summary: "done" });
    const closed = await prisma.raw.conversation.findUniqueOrThrow({ where: { id: conv.id } });
    expect(closed.status).toBe("closed");
    expect(closed.closedAt).toBeInstanceOf(Date);

    await new Promise((r) => setTimeout(r, 5));
    await prisma.raw.message.create({ data: { workspaceId: wsId, conversationId: conv.id, from: "them", body: "back", t: "10:00" } });
    const flipped = await prisma.raw.conversation.findUniqueOrThrow({ where: { id: conv.id } });
    expect(flipped.status).toBe("human"); // the trigger
    expect(flipped.closedAt).not.toBeNull();

    await Promise.all([svc.onInbound(wsId, conv.id, { created: false }), svc.onInbound(wsId, conv.id, { created: false })]);
    const after = await prisma.raw.conversation.findUniqueOrThrow({ where: { id: conv.id } });
    expect(after.closedAt).toBeNull();
    expect(after.closingSummary).toBeNull();
    expect(after.openedSource).toBe("contact");
    expect(after.lastIncomingAt).toBeInstanceOf(Date);
  });

  it("two concurrent auto-close sweeps close an eligible conversation once", async () => {
    await prisma.raw.workspace.update({ where: { id: wsId }, data: { autoCloseMinutes: 30 } });
    const old = new Date(Date.now() - 2 * 3600_000);
    const conv = await newConv({ lastHumanReplyAt: old, lastIncomingAt: new Date(old.getTime() - 60_000) });
    const fresh = await newConv({ lastHumanReplyAt: new Date() });
    const ai = await newConv({ lastHumanReplyAt: old, aiEnabled: true });
    const [a, b] = await Promise.all([svc.sweepAutoClose(), svc.sweepAutoClose()]);
    expect(a + b).toBeGreaterThanOrEqual(1);
    const rows = await prisma.raw.conversation.findMany({ where: { id: { in: [conv.id, fresh.id, ai.id] } } });
    const by = new Map(rows.map((r) => [r.id, r]));
    expect(by.get(conv.id)!.status).toBe("closed");
    expect(by.get(conv.id)!.closedBySource).toBe("auto_close");
    expect(by.get(fresh.id)!.status).toBe("human");
    expect(by.get(ai.id)!.status).toBe("human");
    const v = by.get(conv.id)!.version;
    await svc.sweepAutoClose();
    expect((await prisma.raw.conversation.findUniqueOrThrow({ where: { id: conv.id } })).version).toBe(v);
    await prisma.raw.workspace.update({ where: { id: wsId }, data: { autoCloseMinutes: null } });
  });

  it("a collaborator sees the conversation under assigned-only visibility (Prisma and raw SQL)", async () => {
    const [a, b] = users;
    const mine = await newConv({ assigneeId: a });
    const collab = await newConv({ assigneeId: null });
    const other = await newConv({ assigneeId: null });
    await prisma.raw.conversationCollaborator.create({ data: { conversationId: collab.id, userId: b } });
    await prisma.raw.conversationCollaborator.create({ data: { conversationId: collab.id, userId: a } });

    const scopeA = visibleConversationWhere({ conversationVisibility: "assigned" }, a);
    const scopeB = visibleConversationWhere({ conversationVisibility: "assigned" }, b);
    const ids = [mine.id, collab.id, other.id];
    const seen = async (scope: Prisma.ConversationWhereInput) =>
      (await prisma.raw.conversation.findMany({ where: { AND: [{ workspaceId: wsId, id: { in: ids } }, scope] }, select: { id: true } }))
        .map((r) => r.id)
        .sort();
    expect(await seen(scopeA)).toEqual([mine.id, collab.id].sort());
    expect(await seen(scopeB)).toEqual([collab.id]);

    const rows = await prisma.raw.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT c."id" FROM "Conversation" c WHERE c."workspaceId" = ${wsId} AND c."id" IN (${Prisma.join(ids)}) ${conversationScopeSql(scopeB, "c")}`,
    );
    expect(rows.map((r) => r.id)).toEqual([collab.id]);
  });
});
