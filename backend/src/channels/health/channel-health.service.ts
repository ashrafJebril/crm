import { HttpException, Inject, Injectable, Logger, OnModuleDestroy, Optional } from "@nestjs/common";
import type { Channel } from "@prisma/client";
import { ZernioBudget } from "../../campaigns/sending/zernio-budget";
import { ZernioClient, type ZernioWhatsAppTemplate } from "../../integrations/zernio.client";
import { PrismaService } from "../../prisma/prisma.service";
import { credentialsFor } from "../channel-credentials";
import { toChannelDto, type ChannelDto } from "../channel-dto";
import { channelError } from "../channel-errors";
import { MetaGraphClient } from "../whatsapp/meta-graph.client";
import { evaluateAlerts, type AlertChange } from "./health-alerts";
import { healthCooldownMs, healthWebhookWsPerMin, healthWsPerMin } from "./health-config";
import {
  asChannelHealth,
  mergeHealth,
  SIGNAL_NAMES,
  type ChannelHealth,
  type HealthTrigger,
  type RawHealthRead,
} from "./health-model";
import { readMetaHealth } from "./meta-health.reader";
import { readZernioHealth } from "./zernio-health.reader";
import { snapshotTemplates, type NumberTemplates } from "./template-snapshot";
import { HealthCheckTrigger } from "./health-check-trigger";
import { readPageHealth, resubscribePage } from "./page-health.reader";
import type { FetchLike } from "../whatsapp/meta-graph.client";

/** Injection token for the Zernio budget (specs pass one with a virtual clock). */
export const HEALTH_BUDGET = Symbol("HEALTH_BUDGET");

export const HEALTH_PROVIDERS = new Set(["zernio", "meta"]);

/**
 * Per-workspace live-check cap (`HEALTH_CHECK_WS_PER_MIN`, default 10 per
 * rolling minute). In memory, per machine, like SP-19's limits
 * (`min_machines_running = 1`).
 */
export class HealthCheckLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(readonly perMinute: number = healthWsPerMin()) {}

  take(ws: string, nowMs: number): { ok: true } | { ok: false; retryAfter: number } {
    const recent = (this.hits.get(ws) ?? []).filter((t) => t > nowMs - 60_000);
    if (recent.length >= this.perMinute) {
      this.hits.set(ws, recent);
      return { ok: false, retryAfter: Math.max(1, Math.ceil((recent[0] + 60_000 - nowMs) / 1000)) };
    }
    recent.push(nowMs);
    this.hits.set(ws, recent);
    return { ok: true };
  }

  /** Give back a slot whose check never ran (it lost the per-number claim). */
  refund(ws: string, nowMs: number): void {
    const list = this.hits.get(ws);
    const i = list?.lastIndexOf(nowMs) ?? -1;
    if (list && i >= 0) list.splice(i, 1);
  }
}

/** What the optional downgrade hook receives (Task 2 binds notifications). */
export interface HealthDowngrade {
  channel: Channel;
  health: ChannelHealth;
  changes: AlertChange[];
}

/** Extra hooks for one check (the sweep uses them; the live check does not). */
export interface CheckReadOptions {
  /** Receives the Zernio templates list this check read (only on a successful read). */
  onZernioTemplates?: (list: ZernioWhatsAppTemplate[]) => void;
}

export interface ClaimedCheckResult {
  channel: ChannelDto;
  /** False when the claim was superseded before the write (nothing written). */
  written: boolean;
  /** The downgrades this check notified (empty unless written). */
  changes: AlertChange[];
}

/**
 * SP-14 number health. `check` is the live check (`POST
 * /channels/:id/health/check`); `claim` + `checkClaimed` are what the sweep
 * uses. Every write is raw SQL so `Channel.updatedAt` (SP-19's routing
 * tie-break) never moves (ruling R3):
 *  - claim: sets `healthAttemptedAt` only when it is null or older than the
 *    cooldown (the cooldown and the cross-machine lease in one statement);
 *  - write: sets `health` and `healthCheckedAt` only while `healthAttemptedAt`
 *    still equals this check's claim token (fencing).
 */
@Injectable()
export class ChannelHealthService implements OnModuleDestroy {
  private readonly log = new Logger(ChannelHealthService.name);
  readonly wsLimiter = new HealthCheckLimiter();
  /** Review m1: webhook-triggered checks per workspace per minute (`HEALTH_WEBHOOK_WS_PER_MIN`). */
  readonly webhookLimiter = new HealthCheckLimiter(healthWebhookWsPerMin());
  /** Review m2: deferred webhook re-checks, one per channel. */
  private readonly rechecks = new Map<string, { cancelled: boolean; run?: Promise<unknown> }>();
  private readonly inFlight = new Set<Promise<unknown>>();
  /** Timer used for deferred re-checks (specs replace it). */
  defer: (fn: () => void, ms: number) => void = (fn, ms) => {
    setTimeout(fn, ms).unref?.();
  };
  private readonly budget: ZernioBudget;
  /** Called after a won write that found downgrades (at most once per downgrade). */
  onDowngrade?: (e: HealthDowngrade) => Promise<void> | void;
  /** parity:meta — fetch for Facebook / Instagram page reads (specs replace it). */
  pageFetch: FetchLike = (u, i) => fetch(u, i);

  constructor(
    private readonly prisma: PrismaService,
    private readonly zernio: ZernioClient,
    private readonly graph: MetaGraphClient,
    @Optional() @Inject(HEALTH_BUDGET) budget?: ZernioBudget,
    // SP-14 Task 2: provider webhooks reach `checkFromWebhook` through this
    // global bridge (IntegrationsModule cannot import ChannelsModule).
    @Optional() trigger?: HealthCheckTrigger,
  ) {
    this.budget = budget ?? ZernioBudget.shared();
    trigger?.bind((ws, id) => this.checkFromWebhook(ws, id));
  }

  get cooldownMs(): number {
    return healthCooldownMs();
  }

  /** The live check. Answers the channel DTO with its new health. */
  async check(workspaceId: string, id: string, opts: { trigger?: HealthTrigger; now?: Date } = {}): Promise<ChannelDto> {
    const now = opts.now ?? new Date();
    const row = await this.prisma.channel.findFirst({ where: { id, workspaceId } });
    if (!row) throw channelError("channels.not_found");
    assertCheckable(row);

    // Review m1: webhook-triggered checks have their own per-workspace cap, so
    // a WABA-wide fan-out never takes the slots "Check now" uses.
    const limiter = opts.trigger === "webhook" ? this.webhookLimiter : this.wsLimiter;
    const slot = limiter.take(workspaceId, now.getTime());
    if (!slot.ok) throw channelError("channels.health_check_busy", { retryAfter: slot.retryAfter });

    const token = await this.claim(row.id, workspaceId, now, this.cooldownMs);
    if (!token) {
      limiter.refund(workspaceId, now.getTime());
      const cur = await this.prisma.channel.findFirst({
        where: { id: row.id, workspaceId },
        select: { healthAttemptedAt: true },
      });
      const attempted = cur?.healthAttemptedAt instanceof Date ? cur.healthAttemptedAt.getTime() : now.getTime();
      const nextAt = new Date(Math.max(attempted + this.cooldownMs, now.getTime() + 1000));
      throw channelError("channels.health_check_cooldown", {
        retryAfter: Math.max(1, Math.ceil((nextAt.getTime() - now.getTime()) / 1000)),
        nextAt: nextAt.toISOString(),
      });
    }
    return (await this.checkClaimed(row, token, opts.trigger ?? "manual", now)).channel;
  }

  /**
   * SP-14 `GET /channels/:id/templates`: the number's template snapshot from
   * its stored health. No provider call; the live per-sender read at launch
   * stays the authority. Unknown or foreign id → 404 `channels.not_found`.
   */
  async templates(workspaceId: string, id: string): Promise<NumberTemplates> {
    const row = await this.prisma.channel.findFirst({
      where: { id, workspaceId },
      select: { id: true, health: true, provider: true, externalId: true },
    });
    if (!row) throw channelError("channels.not_found");
    return snapshotTemplates(row.id, row.health, { provider: row.provider, externalId: row.externalId ?? null });
  }

  /**
   * SP-14 webhooks (ruling 12 and 15): a provider event asks for a check of
   * one number. The payload is only a trigger. The cooldown and the
   * workspace cap still apply: a refusal (429), an unsupported or
   * disconnected number is logged at debug level and swallowed. Never throws.
   */
  async checkFromWebhook(workspaceId: string, id: string, now: Date = new Date()): Promise<boolean> {
    // Review m2: a re-check is already scheduled for this number; this event is covered by it.
    if (this.rechecks.has(id)) return false;
    try {
      await this.check(workspaceId, id, { trigger: "webhook", now });
      return true;
    } catch (e) {
      const status = e instanceof HttpException ? e.getStatus() : 0;
      if (status === 429) {
        // Cooldown or the webhook cap: the event happened, so check once it ends.
        const body = (e as HttpException).getResponse() as { retryAfter?: number; nextAt?: string };
        const waitMs = Math.max(1, Number(body?.retryAfter) || 1) * 1000;
        const nextAtMs = body?.nextAt ? Date.parse(body.nextAt) : now.getTime() + waitMs;
        this.scheduleRecheck(workspaceId, id, waitMs, nextAtMs);
        this.log.debug(`webhook health check of channel ${id} deferred ${waitMs} ms`);
      } else if (status === 400 || status === 404 || status === 409) {
        this.log.debug(`webhook health check of channel ${id} not run: ${status}`);
      } else {
        this.log.warn(`webhook health check of channel ${id} failed: ${(e as Error)?.name ?? "error"}`);
      }
      return false;
    }
  }

  /**
   * Review m2: at most one deferred webhook re-check per number, in memory.
   * It runs as a webhook check at the end of the cooldown (or the cap's
   * window); events arriving meanwhile are coalesced into it.
   */
  private scheduleRecheck(workspaceId: string, id: string, waitMs: number, nextAtMs: number): void {
    if (this.rechecks.has(id)) return;
    const entry: { cancelled: boolean; run?: Promise<unknown> } = { cancelled: false };
    this.rechecks.set(id, entry);
    this.defer(() => {
      if (entry.cancelled) return;
      this.rechecks.delete(id);
      entry.run = this.checkFromWebhook(workspaceId, id, new Date(Math.max(Date.now(), nextAtMs)));
      this.inFlight.add(entry.run);
      void entry.run.finally(() => this.inFlight.delete(entry.run as Promise<unknown>));
    }, waitMs);
  }

  /** Channel ids with a deferred re-check pending. */
  pendingRechecks(): string[] {
    return [...this.rechecks.keys()];
  }

  /** Resolves once every fired re-check has settled (specs). */
  async idleRechecks(): Promise<void> {
    while (this.inFlight.size) await Promise.all([...this.inFlight]);
  }

  onModuleDestroy(): void {
    for (const e of this.rechecks.values()) e.cancelled = true;
    this.rechecks.clear();
  }

  /**
   * Claim the number for a check: sets `healthAttemptedAt = now` when it is
   * null or at least `minAgeMs` old. Returns the claim token (`now`), or null
   * when another check holds it (cooldown or a concurrent check).
   */
  async claim(id: string, workspaceId: string, now: Date, minAgeMs: number): Promise<Date | null> {
    const at = now.toISOString();
    const cutoff = new Date(now.getTime() - minAgeMs).toISOString();
    // ISO strings cast to timestamp(3) keep the UTC wall clock, as Prisma stores DateTime.
    const n = await this.prisma.$executeRaw`UPDATE "Channel" SET "healthAttemptedAt" = ${at}::timestamp(3) WHERE "id" = ${id} AND "workspaceId" = ${workspaceId} AND ("healthAttemptedAt" IS NULL OR "healthAttemptedAt" <= ${cutoff}::timestamp(3))`;
    return Number(n) === 1 ? new Date(now.getTime()) : null;
  }

  /** Fenced write: only while `healthAttemptedAt` still equals `token`. */
  async write(id: string, token: Date, health: ChannelHealth): Promise<boolean> {
    const json = JSON.stringify(health);
    // healthCheckedAt mirrors health.checkedAt: it moves only on a check that
    // read something (fix round 1, M4), else it keeps the previous value.
    const at = health.checkedAt;
    const tok = token.toISOString();
    const n = await this.prisma.$executeRaw`UPDATE "Channel" SET "health" = ${json}::jsonb, "healthCheckedAt" = ${at}::timestamp(3) WHERE "id" = ${id} AND "healthAttemptedAt" = ${tok}::timestamp(3)`;
    return Number(n) === 1;
  }

  /**
   * Read, merge and write a number this caller has claimed (`token`). The
   * previous health is re-read after the claim, so it is the latest one any
   * fenced writer stored. Never throws for a provider failure: failing
   * fields become unknown with their error key.
   */
  async checkClaimed(
    row: Pick<Channel, "id" | "workspaceId">,
    token: Date,
    trigger: HealthTrigger,
    now: Date = token,
    opts: CheckReadOptions = {},
  ): Promise<ClaimedCheckResult> {
    const fresh = await this.prisma.channel.findFirst({ where: { id: row.id, workspaceId: row.workspaceId } });
    if (!fresh) throw channelError("channels.not_found");
    // Final review I1: a health read from another account (the row was
    // re-pointed) is no previous: no lastKnown, and a silent baseline.
    const previous = asChannelHealth(fresh.health, { provider: fresh.provider, externalId: fresh.externalId ?? null });
    const read = await this.read(fresh, opts);
    const health = mergeHealth(previous, read, { now, trigger });
    const { changes, alerts } = evaluateAlerts(previous?.alerts ?? null, health, now);
    health.alerts = alerts;

    const written = await this.write(fresh.id, token, health);
    if (!written) this.log.log(`health check of channel ${fresh.id} was superseded; nothing written`);
    if (written && changes.length && this.onDowngrade) {
      try {
        // The notifier words `from` with the previous health: pass the one used here.
        await this.onDowngrade({ channel: { ...fresh, health: previous as unknown as Channel["health"] }, health, changes });
      } catch (e) {
        // At most once (ruling 8): the write stands; a lost alert is logged.
        this.log.warn(`downgrade hook failed for channel ${fresh.id}: ${(e as Error)?.name ?? "error"}`);
      }
    }
    const after = await this.prisma.channel.findFirst({ where: { id: fresh.id, workspaceId: fresh.workspaceId } });
    return { channel: toChannelDto(after ?? fresh, {}, now), written, changes: written ? changes : [] };
  }

  /** One provider read for the channel. Never throws. */
  private async read(row: Channel, opts: CheckReadOptions = {}): Promise<RawHealthRead> {
    const provider = row.provider === "meta" ? "meta" : "zernio";
    // The account this read is for (I1): the credentials' one, else the row's.
    let accountId: string | null = row.externalId ?? null;
    try {
      const creds = await credentialsFor(this.prisma, row);
      accountId = creds.externalId ?? null;
      const effective = creds.provider === "meta" || creds.provider === "zernio" ? creds.provider : provider;
      // parity:meta — a Meta-direct Facebook Page / Instagram channel.
      if (isPageChannel(row)) {
        return await readPageHealth(this.pageFetch, row.kind as "facebook" | "instagram", creds, await this.pageIdOf(row, creds.externalId), metaApp());
      }
      if (effective === "zernio") {
        return await readZernioHealth(this.zernio, this.budget, creds.externalId, { onTemplates: opts.onZernioTemplates });
      }
      return await readMetaHealth(this.graph, creds, await this.wabaIdOf(row));
    } catch (e) {
      this.log.warn(`health read failed for channel ${row.id}: ${(e as Error)?.name ?? "error"}`);
      const fields: RawHealthRead["fields"] = {};
      for (const f of SIGNAL_NAMES) fields[f] = { error: "check_failed" };
      return { provider, accountId, fields, templates: { error: "check_failed" } };
    }
  }

  /**
   * parity:meta — "Refresh permissions" for a Facebook / Instagram channel:
   * resubscribe its Page to our app with every inbox field, then re-check
   * (bypassing the cooldown, still claimed so concurrent checks fence).
   */
  async resubscribe(
    workspaceId: string,
    id: string,
    now: Date = new Date(),
  ): Promise<{ ok: boolean; error: string | null; channel: ChannelDto }> {
    const row = await this.prisma.channel.findFirst({ where: { id, workspaceId } });
    if (!row) throw channelError("channels.not_found");
    if (!isPageChannel(row)) throw channelError("channels.health_unsupported", { provider: row.provider });
    if (row.status === "disconnected") throw channelError("channels.disconnected", { channelId: row.id });
    const creds = await credentialsFor(this.prisma, row);
    const pageId = await this.pageIdOf(row, creds.externalId);
    let result: { ok: boolean; error: string | null };
    if (!creds.accessToken) result = { ok: false, error: "missing_credentials" };
    else if (!pageId) result = { ok: false, error: "missing_data" };
    else result = await resubscribePage(this.pageFetch, pageId, creds.accessToken);

    const slot = this.wsLimiter.take(workspaceId, now.getTime());
    if (!slot.ok) throw channelError("channels.health_check_busy", { retryAfter: slot.retryAfter });
    const token = await this.claim(row.id, workspaceId, now, 0);
    if (!token) {
      this.wsLimiter.refund(workspaceId, now.getTime());
      const fresh = await this.prisma.channel.findFirst({ where: { id: row.id, workspaceId } });
      return { ...result, channel: toChannelDto(fresh ?? row, {}, now) };
    }
    const checked = await this.checkClaimed(row, token, "manual", now);
    return { ...result, channel: checked.channel };
  }

  /** The Page a page channel's webhook subscription lives on (IG: `Integration.raw.linkedFbPageId`). */
  private async pageIdOf(row: Channel, externalId: string | null): Promise<string | null> {
    if (row.kind === "facebook") return externalId ?? row.externalId ?? null;
    const cfg = row.config as Record<string, unknown> | null;
    if (cfg && typeof cfg === "object" && typeof cfg.linkedFbPageId === "string" && cfg.linkedFbPageId) return cfg.linkedFbPageId;
    const integ = row.integrationId
      ? await this.prisma.integration.findFirst({ where: { id: row.integrationId }, select: { raw: true } })
      : await this.prisma.integration.findFirst({
          where: { workspaceId: row.workspaceId, platform: "instagram", provider: "meta" },
          select: { raw: true },
        });
    if (integ?.raw) {
      try {
        const raw = JSON.parse(integ.raw) as { linkedFbPageId?: unknown };
        if (typeof raw?.linkedFbPageId === "string" && raw.linkedFbPageId) return raw.linkedFbPageId;
      } catch {
        /* fall through */
      }
    }
    // Only one Page can be connected per workspace (Meta-direct): use it.
    const fb = await this.prisma.integration.findFirst({
      where: { workspaceId: row.workspaceId, platform: "facebook", provider: "meta" },
      select: { pageId: true },
    });
    return fb?.pageId ?? null;
  }

  /** `Channel.config.wabaId`, else `Integration.raw.wabaId` for a legacy-linked number. */
  private async wabaIdOf(row: Channel): Promise<string | null> {
    const cfg = row.config as Record<string, unknown> | null;
    if (cfg && typeof cfg === "object" && typeof cfg.wabaId === "string" && cfg.wabaId) return cfg.wabaId;
    if (!row.integrationId) return null;
    const integ = await this.prisma.integration.findFirst({ where: { id: row.integrationId }, select: { raw: true } });
    if (!integ?.raw) return null;
    try {
      const raw = JSON.parse(integ.raw) as { wabaId?: unknown };
      return typeof raw?.wabaId === "string" && raw.wabaId ? raw.wabaId : null;
    } catch {
      return null;
    }
  }
}

/** parity:meta — a Meta-direct Facebook Page / Instagram channel (token + subscription health). */
export function isPageChannel(row: Pick<Channel, "kind" | "provider">): boolean {
  return (row.kind === "facebook" || row.kind === "instagram") && row.provider === "meta";
}

/** The main Meta app (FB/IG), for debug_token; both unset → the /me fallback. */
function metaApp(): { appId?: string; appSecret?: string } {
  return { appId: process.env.META_APP_ID || undefined, appSecret: process.env.META_APP_SECRET || undefined };
}

/** Only connected Zernio / Meta WhatsApp numbers and Meta-direct Facebook / Instagram channels have a health. */
export function assertCheckable(row: Pick<Channel, "id" | "kind" | "provider" | "status">): void {
  if (isPageChannel(row)) {
    if (row.status === "disconnected") throw channelError("channels.disconnected", { channelId: row.id });
    return;
  }
  if (row.kind !== "whatsapp" || !HEALTH_PROVIDERS.has(row.provider)) {
    throw channelError("channels.health_unsupported", { provider: row.provider });
  }
  if (row.status === "disconnected") throw channelError("channels.disconnected", { channelId: row.id });
}
