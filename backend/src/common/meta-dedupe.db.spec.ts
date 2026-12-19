/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * parity:meta — the mid advisory lock against real Postgres: two deliveries of
 * one mid over two connections at once → exactly one Message row. Skipped
 * unless PARITY_TEST_DATABASE_URL names a migrated, disposable database
 * (e.g. postgresql://aram:aram@localhost:5440/parity_test). Creates one
 * throwaway workspace and deletes it.
 */
import { PrismaClient } from "@prisma/client";
import { insertOnceByMid } from "./meta-dedupe";
import { WebhookRawService } from "../webhook-raw/webhook-raw.service";

const URL = process.env.PARITY_TEST_DATABASE_URL;
const run = URL ? describe : describe.skip;

run("meta-dedupe.db.spec.ts (Postgres)", () => {
  const tag = `metadedupe_${Date.now()}`;
  let one: PrismaClient;
  let two: PrismaClient;

  beforeAll(async () => {
    one = new PrismaClient({ datasources: { db: { url: URL } } });
    two = new PrismaClient({ datasources: { db: { url: URL } } });
    await one.workspace.create({ data: { id: tag, name: tag, slug: tag, timezone: "Asia/Riyadh" } });
    await one.contact.create({
      data: { id: `${tag}_c`, workspaceId: tag, name: "Race", industry: "test", lifecycle: "lead", source: "test", lastSeen: "now" },
    });
    await one.conversation.create({
      data: {
        id: `${tag}_cv`,
        workspaceId: tag,
        contactId: `${tag}_c`,
        unread: 0,
        pinned: false,
        lastAt: "now",
        lastFrom: "them",
        preview: "",
        channel: "facebook",
        status: "human",
        intent: "—",
        confidence: 0,
      },
    });
  });

  afterAll(async () => {
    await one.message.deleteMany({ where: { workspaceId: tag } });
    await one.conversation.deleteMany({ where: { workspaceId: tag } });
    await one.contact.deleteMany({ where: { workspaceId: tag } });
    await one.workspace.delete({ where: { id: tag } });
    await one.$disconnect();
    await two.$disconnect();
  });

  it("two concurrent inserts of one mid store one row", async () => {
    const insert = (c: PrismaClient, body: string) =>
      insertOnceByMid(c as any, tag, "m_db_race", async (tx) => {
        // Hold the lock a moment so the other writer must wait on it.
        await new Promise((r) => setTimeout(r, 150));
        return tx.message.create({ data: { workspaceId: tag, conversationId: `${tag}_cv`, from: "them", body, t: "", metaMessageId: "m_db_race" } });
      });
    const results = await Promise.all([insert(one, "a"), insert(two, "b")]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await one.message.count({ where: { workspaceId: tag, metaMessageId: "m_db_race" } })).toBe(1);
  });
});

run("webhook-raw standalone referral lookup (Postgres jsonb containment)", () => {
  let db: PrismaClient;
  const sender = `psid_${Date.now()}`;
  beforeAll(() => {
    db = new PrismaClient({ datasources: { db: { url: URL } } });
  });
  afterAll(async () => {
    await db.webhookEventRaw.deleteMany({ where: { provider: "meta_page", payload: { path: ["tag"], equals: sender } } });
    await db.$disconnect();
  });

  it("finds the referral-only event for the sender within the window", async () => {
    const at = Date.now() - 60_000;
    const payload = {
      tag: sender,
      object: "page",
      entry: [{ id: "PAGE_X", messaging: [{ sender: { id: sender }, recipient: { id: "PAGE_X" }, timestamp: at, referral: { source: "ADS", ad_id: "42" } }] }],
    };
    await db.webhookEventRaw.create({ data: { provider: "meta_page", payload } });
    const svc = new WebhookRawService(db as any);
    const hit = await svc.recentStandaloneReferral(sender, "PAGE_X", new Date(Date.now() - 30 * 60_000));
    expect(hit).toEqual({ referral: { source: "ADS", ad_id: "42" }, at: new Date(at) });
    expect(await svc.recentStandaloneReferral("someone-else", "PAGE_X", new Date(Date.now() - 30 * 60_000))).toBeNull();
  });
});
