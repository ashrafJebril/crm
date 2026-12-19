import type { PrismaService } from "../prisma/prisma.service";

/**
 * respond.io parity (parity:meta): race-safe "insert this provider message
 * once". Meta redelivers webhooks and can deliver the same `mid` twice at the
 * same moment; `Message.metaMessageId` has no unique index yet, so the old
 * find-then-insert could store both. The check and the insert now run in one
 * transaction holding a Postgres advisory lock on (workspace, mid): the
 * second writer waits, then finds the first one's row.
 *
 * The lock is transaction-scoped (released on commit/rollback) and keyed by
 * `hashtext(workspaceId:mid)`; a 32-bit collision only serialises two
 * unrelated inserts, it never drops one.
 */

/** What the callback may use inside the transaction. */
export type MidTx = Pick<PrismaService, "message" | "conversation" | "contact">;

type TxRunner = Pick<PrismaService, "$transaction" | "message">;

export function midLockKey(workspaceId: string, mid: string): string {
  return `${workspaceId}:${mid}`;
}

/**
 * Run `fn` only when no Message in the workspace carries `mid` yet. Returns
 * `fn`'s result, or null when the mid is already stored (a duplicate). A
 * null/empty mid cannot be deduplicated: `fn` simply runs.
 */
export async function insertOnceByMid<T>(
  prisma: TxRunner,
  workspaceId: string,
  mid: string | null | undefined,
  fn: (tx: MidTx) => Promise<T>,
): Promise<T | null> {
  if (!mid) return fn(prisma as unknown as MidTx);
  // Cheap pre-check outside the lock: most redeliveries stop here.
  const pre = await prisma.message.findFirst({ where: { workspaceId, metaMessageId: mid }, select: { id: true } });
  if (pre) return null;
  const key = midLockKey(workspaceId, mid);
  return prisma.$transaction(async (tx) => {
    const t = tx as unknown as MidTx & { $executeRaw: PrismaService["$executeRaw"] };
    await t.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
    const seen = await t.message.findFirst({ where: { workspaceId, metaMessageId: mid }, select: { id: true } });
    if (seen) return null;
    return fn(t);
  });
}

/**
 * The outbound side: a message we just sent may already be stored because
 * Meta's echo webhook won the race. Then the echo row becomes ours (not an
 * echo, with the sender and tag); otherwise a new row is inserted. Same lock.
 */
export async function upsertOutboundByMid(
  prisma: TxRunner,
  workspaceId: string,
  mid: string | null | undefined,
  data: { create: Record<string, unknown>; adopt: Record<string, unknown> },
): Promise<{ id: string; adopted: boolean }> {
  const create = async (tx: MidTx) => {
    const row = await tx.message.create({ data: data.create as never, select: { id: true } });
    return { id: row.id, adopted: false };
  };
  if (!mid) return create(prisma as unknown as MidTx);
  const key = midLockKey(workspaceId, mid);
  return prisma.$transaction(async (tx) => {
    const t = tx as unknown as MidTx & { $executeRaw: PrismaService["$executeRaw"] };
    await t.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
    const seen = await t.message.findFirst({ where: { workspaceId, metaMessageId: mid }, select: { id: true } });
    if (seen) {
      await t.message.update({ where: { id: seen.id }, data: data.adopt as never });
      return { id: seen.id, adopted: true };
    }
    return create(t);
  });
}
