import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { PrismaService } from "../prisma/prisma.service";

/** Realtime event the inbox listens to for presence dots. */
export const PRESENCE_UPDATED = "presence.updated";
/** No heartbeat for this long → away. */
export const AWAY_AFTER_MS = 5 * 60_000;
/** Away and still no heartbeat for this long → offline (a crashed tab or instance). */
export const OFFLINE_AFTER_MS = 30 * 60_000;
/** lastSeenAt is written at most this often while a user stays online. */
export const SEEN_WRITE_MS = 60_000;

export type PresenceStatus = "online" | "away" | "offline";
export interface PresencePayload {
  userId: string;
  status: PresenceStatus;
  lastSeenAt: string | null;
}
type Emit = (workspaceId: string, event: string, payload: unknown) => void;

/**
 * respond.io parity: agent presence. The socket gateway reports connects,
 * disconnects and `presence.heartbeat` messages (the web app sends one a
 * minute while the agent is active); this keeps User.status (online | away |
 * offline) and User.lastSeenAt, and pushes `presence.updated` to every
 * workspace the user belongs to on each status change.
 *
 * Socket counts are per process (the socket.io adapter is in-memory): a user
 * goes offline when their last socket on this instance closes; another
 * instance's heartbeat brings them back within a minute.
 */
@Injectable()
export class PresenceService {
  private readonly log = new Logger(PresenceService.name);
  private readonly sockets = new Map<string, Set<string>>();
  private readonly lastWrite = new Map<string, number>();
  private emit: Emit | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** The gateway attaches its emitter on init (no RealtimeService cycle). */
  attach(emit: Emit): void {
    this.emit = emit;
  }

  socketCount(userId: string): number {
    return this.sockets.get(userId)?.size ?? 0;
  }

  async onConnect(userId: string, socketId: string): Promise<void> {
    const set = this.sockets.get(userId) ?? new Set<string>();
    set.add(socketId);
    this.sockets.set(userId, set);
    await this.markOnline(userId, true);
  }

  async heartbeat(userId: string): Promise<void> {
    await this.markOnline(userId, false);
  }

  async onDisconnect(userId: string, socketId: string): Promise<void> {
    const set = this.sockets.get(userId);
    set?.delete(socketId);
    if (set && set.size > 0) return;
    this.sockets.delete(userId);
    this.lastWrite.delete(userId);
    await this.setStatus(userId, "offline", { status: { not: "offline" } });
  }

  /** Online now. Writes lastSeenAt at most once a minute unless the status changes. */
  private async markOnline(userId: string, force: boolean): Promise<void> {
    const now = new Date();
    try {
      const changed = await this.setStatus(userId, "online", { status: { not: "online" } }, now);
      if (changed) return;
      const last = this.lastWrite.get(userId) ?? 0;
      if (!force && now.getTime() - last < SEEN_WRITE_MS) return;
      await this.prisma.user.updateMany({ where: { id: userId }, data: { lastSeenAt: now } });
      this.lastWrite.set(userId, now.getTime());
    } catch (e) {
      this.log.warn(`presence online write failed user=${userId}: ${(e as Error).message}`);
    }
  }

  /**
   * Conditional status write (`where` holds the expected previous state);
   * emits only when a row changed. Returns whether it changed.
   */
  private async setStatus(
    userId: string,
    status: PresenceStatus,
    where: Record<string, unknown>,
    seenAt?: Date,
  ): Promise<boolean> {
    try {
      const res = await this.prisma.user.updateMany({
        where: { id: userId, ...where },
        data: { status, ...(seenAt ? { lastSeenAt: seenAt } : {}) },
      });
      if (seenAt) this.lastWrite.set(userId, seenAt.getTime());
      if (res.count === 0) return false;
      const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { lastSeenAt: true } });
      await this.broadcast({ userId, status, lastSeenAt: user?.lastSeenAt?.toISOString() ?? null });
      return true;
    } catch (e) {
      this.log.warn(`presence write failed user=${userId}: ${(e as Error).message}`);
      return false;
    }
  }

  private async broadcast(payload: PresencePayload): Promise<void> {
    if (!this.emit) return;
    const memberships = await this.prisma.workspaceMember.findMany({
      where: { userId: payload.userId },
      select: { workspaceId: true },
    });
    for (const m of memberships) this.emit(m.workspaceId, PRESENCE_UPDATED, payload);
  }

  /** online → away after AWAY_AFTER_MS without a heartbeat; away → offline after OFFLINE_AFTER_MS. */
  @Cron(CronExpression.EVERY_MINUTE)
  async sweep(now = new Date()): Promise<{ away: number; offline: number }> {
    let away = 0;
    let offline = 0;
    try {
      const awayCut = new Date(now.getTime() - AWAY_AFTER_MS);
      const idle = await this.prisma.user.findMany({
        where: { status: "online", OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: awayCut } }] },
        select: { id: true },
        take: 1000,
      });
      for (const u of idle) {
        if (await this.setStatus(u.id, "away", { status: "online", OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: awayCut } }] })) away++;
      }
      const offCut = new Date(now.getTime() - OFFLINE_AFTER_MS);
      const gone = await this.prisma.user.findMany({
        where: { status: "away", OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: offCut } }] },
        select: { id: true },
        take: 1000,
      });
      for (const u of gone) {
        if (this.socketCount(u.id) > 0) continue;
        if (await this.setStatus(u.id, "offline", { status: "away", OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: offCut } }] })) offline++;
      }
    } catch (e) {
      this.log.warn(`presence sweep failed: ${(e as Error).message}`);
    }
    return { away, offline };
  }

  /** Every workspace member's presence (GET /team/presence). */
  async list(workspaceId: string): Promise<PresencePayload[]> {
    const members = await this.prisma.workspaceMember.findMany({
      where: { workspaceId },
      select: { user: { select: { id: true, status: true, lastSeenAt: true } } },
    });
    return members.map((m) => ({
      userId: m.user.id,
      status: (["online", "away"].includes(m.user.status) ? m.user.status : "offline") as PresenceStatus,
      lastSeenAt: m.user.lastSeenAt?.toISOString() ?? null,
    }));
  }
}
