/* eslint-disable @typescript-eslint/no-explicit-any */
import { makeFakePrisma, withAdvisoryLocks } from "../channels/test-prisma";
import { insertOnceByMid, midLockKey, upsertOutboundByMid } from "./meta-dedupe";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("insertOnceByMid", () => {
  it("two concurrent deliveries of one mid store exactly one row (advisory lock)", async () => {
    const prisma: any = makeFakePrisma();
    const locks = withAdvisoryLocks(prisma);
    const insert = (label: string) =>
      insertOnceByMid(prisma, "ws1", "m_dup", async (tx) => {
        await tick(); // widen the race window
        return tx.message.create({ data: { workspaceId: "ws1", conversationId: "c1", from: "them", body: label, t: "", metaMessageId: "m_dup" } });
      });
    const [a, b] = await Promise.all([insert("a"), insert("b")]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(prisma.db.message.filter((m: any) => m.metaMessageId === "m_dup")).toHaveLength(1);
    expect(locks.order.every((k) => k.includes(midLockKey("ws1", "m_dup")))).toBe(true);
    expect(locks.order).toHaveLength(2);
  });

  it("returns null for an already stored mid without opening a transaction", async () => {
    const prisma: any = makeFakePrisma({ message: [{ id: "x", workspaceId: "ws1", metaMessageId: "m1" }] as any });
    const fn = jest.fn();
    expect(await insertOnceByMid(prisma, "ws1", "m1", fn)).toBeNull();
    expect(fn).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("scopes the mid to the workspace", async () => {
    const prisma: any = makeFakePrisma({ message: [{ id: "x", workspaceId: "other", metaMessageId: "m1" }] as any });
    expect(await insertOnceByMid(prisma, "ws1", "m1", async () => "stored")).toBe("stored");
  });

  it("runs directly without a mid", async () => {
    const prisma: any = makeFakePrisma();
    expect(await insertOnceByMid(prisma, "ws1", null, async () => 7)).toBe(7);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("upsertOutboundByMid", () => {
  it("adopts an echo that was stored first", async () => {
    const prisma: any = makeFakePrisma({
      message: [{ id: "echo1", workspaceId: "ws1", conversationId: "c1", from: "human", metaMessageId: "m_out", isEcho: true }] as any,
    });
    withAdvisoryLocks(prisma);
    const r = await upsertOutboundByMid(prisma, "ws1", "m_out", {
      create: { workspaceId: "ws1", conversationId: "c1", from: "human", body: "hi", t: "", metaMessageId: "m_out" },
      adopt: { isEcho: false, messagingTag: "HUMAN_AGENT", sentById: "u1" },
    });
    expect(r).toEqual({ id: "echo1", adopted: true });
    expect(prisma.db.message).toHaveLength(1);
    expect(prisma.db.message[0]).toMatchObject({ isEcho: false, messagingTag: "HUMAN_AGENT", sentById: "u1" });
  });

  it("inserts when no row has the mid", async () => {
    const prisma: any = makeFakePrisma();
    withAdvisoryLocks(prisma);
    const r = await upsertOutboundByMid(prisma, "ws1", "m_new", {
      create: { workspaceId: "ws1", conversationId: "c1", from: "human", body: "hi", t: "", metaMessageId: "m_new" },
      adopt: {},
    });
    expect(r.adopted).toBe(false);
    expect(prisma.db.message).toHaveLength(1);
  });
});
