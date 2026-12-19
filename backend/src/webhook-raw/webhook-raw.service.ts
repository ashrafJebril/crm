import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

/** Providers whose webhook bodies are kept. */
export type RawProvider = "meta_page" | "meta_whatsapp";

/** What a processor reports back about the payload it handled. */
export interface RawRunContext {
  /** Workspaces the payload touched (the row keeps the id when exactly one). */
  workspaceIds: Set<string>;
  /** True while re-running a stored row (POST /admin/webhook-raw/:id/replay). */
  replay: boolean;
}

export type RawProcessor = (payload: unknown, ctx: RawRunContext) => Promise<unknown>;

export const RAW_RETENTION_DAYS = 30;
const ERROR_MAX = 1000;

/**
 * respond.io parity (parity:meta): `webhook_events_raw`. Every Meta Page /
 * Instagram and WhatsApp webhook body is stored before it is processed and
 * marked processed (or with its error) after, so a bad deploy or a parsing gap
 * can be replayed: processing is idempotent (messages dedupe on their mid).
 *
 * Storage never blocks or fails a webhook: a failed write is logged and the
 * payload is processed anyway. Rows older than 30 days are swept daily.
 *
 * The processors (meta-webhooks, whatsapp) register themselves at
 * construction, so this global module never imports IntegrationsModule.
 */
@Injectable()
export class WebhookRawService {
  private readonly log = new Logger(WebhookRawService.name);
  private readonly processors = new Map<RawProvider, RawProcessor>();

  constructor(private readonly prisma: PrismaService) {}

  register(provider: RawProvider, processor: RawProcessor): void {
    this.processors.set(provider, processor);
  }

  hasProcessor(provider: string): boolean {
    return this.processors.has(provider as RawProvider);
  }

  /** Store a body; null when the write failed (never throws). */
  async store(provider: RawProvider, payload: unknown, workspaceId: string | null = null): Promise<string | null> {
    try {
      const row = await this.prisma.webhookEventRaw.create({
        data: { provider, workspaceId, payload: (payload ?? {}) as Prisma.InputJsonValue },
        select: { id: true },
      });
      return row.id;
    } catch (e) {
      this.log.warn(`raw webhook store failed provider=${provider}: ${(e as Error)?.message ?? "error"}`);
      return null;
    }
  }

  /** Mark a stored body processed (error null) or failed. Never throws. */
  async mark(id: string | null, outcome: { error?: unknown; workspaceIds?: Set<string> }): Promise<void> {
    if (!id) return;
    const ws = outcome.workspaceIds && outcome.workspaceIds.size === 1 ? [...outcome.workspaceIds][0] : undefined;
    const error = outcome.error === undefined || outcome.error === null ? null : errorText(outcome.error);
    try {
      await this.prisma.webhookEventRaw.update({
        where: { id },
        data: { processedAt: new Date(), error, ...(ws ? { workspaceId: ws } : {}) },
      });
    } catch (e) {
      this.log.warn(`raw webhook mark failed id=${id}: ${(e as Error)?.message ?? "error"}`);
    }
  }

  /**
   * Store → process → mark. The processor's error is recorded and rethrown,
   * so the webhook still answers non-200 and Meta retries as before.
   */
  async run<T>(provider: RawProvider, payload: unknown, process: (ctx: RawRunContext) => Promise<T>): Promise<T> {
    const id = await this.store(provider, payload);
    const ctx: RawRunContext = { workspaceIds: new Set(), replay: false };
    try {
      const out = await process(ctx);
      await this.mark(id, { workspaceIds: ctx.workspaceIds });
      return out;
    } catch (e) {
      await this.mark(id, { error: e, workspaceIds: ctx.workspaceIds });
      throw e;
    }
  }

  /** Super-admin replay of one stored body through its provider's processor. */
  async replay(id: string): Promise<{ id: string; provider: string; result: unknown }> {
    const row = await this.prisma.webhookEventRaw.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("Webhook event not found");
    const processor = this.processors.get(row.provider as RawProvider);
    if (!processor) throw new BadRequestException(`No processor for provider ${row.provider}`);
    const ctx: RawRunContext = { workspaceIds: new Set(), replay: true };
    try {
      const result = await processor(row.payload, ctx);
      await this.mark(row.id, { workspaceIds: ctx.workspaceIds });
      return { id: row.id, provider: row.provider, result };
    } catch (e) {
      await this.mark(row.id, { error: e, workspaceIds: ctx.workspaceIds });
      throw e;
    }
  }

  /** Daily retention sweep (04:15 server time). */
  @Cron("0 15 4 * * *")
  async sweep(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - RAW_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    try {
      const res = await this.prisma.webhookEventRaw.deleteMany({ where: { receivedAt: { lt: cutoff } } });
      if (res.count) this.log.log(`raw webhook sweep removed ${res.count} row(s) older than ${RAW_RETENTION_DAYS} days`);
      return res.count;
    } catch (e) {
      this.log.warn(`raw webhook sweep failed: ${(e as Error)?.message ?? "error"}`);
      return 0;
    }
  }

  /**
   * The newest standalone Messenger / Instagram referral (an ad click into an
   * existing thread, delivered as `messaging[].referral` with no message) from
   * `senderId` to `recipientId` since `since`. Uses jsonb containment on the
   * stored bodies (bounded by the provider/receivedAt index). Never throws.
   */
  async recentStandaloneReferral(
    senderId: string,
    recipientId: string,
    since: Date,
  ): Promise<{ referral: unknown; at: Date } | null> {
    try {
      const probe = JSON.stringify({ entry: [{ messaging: [{ sender: { id: senderId }, recipient: { id: recipientId } }] }] });
      const rows = await this.prisma.$queryRaw<Array<{ payload: unknown; receivedAt: Date }>>`
        SELECT "payload", "receivedAt" FROM "WebhookEventRaw"
        WHERE "provider" = 'meta_page' AND "receivedAt" >= ${since.toISOString()}::timestamp(3)
          AND "payload" @> ${probe}::jsonb
        ORDER BY "receivedAt" DESC
        LIMIT 5`;
      for (const row of rows) {
        const hit = findStandaloneReferral(row.payload, senderId, recipientId);
        if (hit) {
          const at = hit.timestamp ? new Date(hit.timestamp) : row.receivedAt;
          if (Number.isFinite(at.getTime()) && at >= since) return { referral: hit.referral, at };
        }
      }
      return null;
    } catch (e) {
      this.log.warn(`standalone referral lookup failed: ${(e as Error)?.message ?? "error"}`);
      return null;
    }
  }
}

/** The newest `messaging[]` event in a page/IG body that is a referral without a message. */
export function findStandaloneReferral(
  payload: unknown,
  senderId: string,
  recipientId: string,
): { referral: unknown; timestamp: number | null } | null {
  const entries = (payload as { entry?: unknown })?.entry;
  if (!Array.isArray(entries)) return null;
  let best: { referral: unknown; timestamp: number | null } | null = null;
  for (const e of entries) {
    const messaging = (e as { messaging?: unknown })?.messaging;
    if (!Array.isArray(messaging)) continue;
    for (const m of messaging as Array<Record<string, unknown>>) {
      const sender = (m.sender as { id?: unknown } | undefined)?.id;
      const recipient = (m.recipient as { id?: unknown } | undefined)?.id;
      if (sender !== senderId || recipient !== recipientId) continue;
      if (!m.referral || m.message || m.postback) continue;
      const ts = typeof m.timestamp === "number" ? m.timestamp : null;
      if (!best || (ts ?? 0) >= (best.timestamp ?? 0)) best = { referral: m.referral, timestamp: ts };
    }
  }
  return best;
}

function errorText(e: unknown): string {
  const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return msg.slice(0, ERROR_MAX);
}
