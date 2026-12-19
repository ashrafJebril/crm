import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { Prisma, type CapiEvent, type CapiSettings } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";
import { ConversationEventsService } from "../conversation-events/conversation-events.service";
import type { CapiServiceContract } from "../parity/parity-contracts";
import { WORKFLOW_TRIGGER_EVENT, type WorkflowTriggerEvent } from "../workflows/workflow-events";
import { graphVersion, metaGraphBase } from "../channels/whatsapp/meta-graph.client";
import { encryptMetaAdsToken, readMetaAdsToken } from "../meta-ads/meta-ads-token";
import {
  buildServerEvent,
  buildUserData,
  eventsBody,
  messagingChannelOf,
  nextAttemptAfter,
  normalizePhone,
  sha256,
  type CapiEventName,
  type CapiServerEvent,
  type CapiSkipReason,
  type MessagingChannel,
} from "./capi-payload";

/** DI token for the `fetch` the outbox uses (specs pass a fake). */
export const CAPI_FETCH = Symbol("CAPI_FETCH");
export type CapiFetch = (url: string, init: RequestInit) => Promise<Response>;

/** A claimed row is leased for this long; a crashed worker's row is picked up again after it. */
const LEASE_MS = 10 * 60_000;
const SEND_TIMEOUT_MS = 15_000;
const META_CHANNELS = ["whatsapp", "facebook", "instagram"];
const DATASET_ID = /^\d{5,32}$/;
const CURRENCY = /^[A-Z]{3}$/;
const TEST_CODE = /^[A-Za-z0-9_-]{1,64}$/;
const WINDOWS = new Set([1, 7, 28]);
export const CAPI_STATUSES = ["queued", "sending", "sent", "failed", "dead", "skipped"] as const;

export interface EnqueueInput {
  eventName: CapiEventName;
  contactId: string;
  conversationId?: string | null;
  orderId?: string | null;
  value?: number | null;
  currency?: string | null;
  eventId?: string | null;
}

export interface CapiSettingsDto {
  enabled: boolean;
  datasetId: string | null;
  /** The token is write-only: only whether one is stored (or the Meta Ads connection's is used). */
  hasToken: boolean;
  tokenSource: "settings" | "meta_ads" | null;
  leadStageKey: string | null;
  purchaseOnOrder: boolean;
  defaultCurrency: string;
  testEventCode: string | null;
  attributionWindowDays: number;
  updatedAt: string | null;
}

export interface CapiSettingsInput {
  enabled?: boolean;
  datasetId?: string | null;
  /** A new token; null or "" clears it; omitted keeps the stored one. */
  accessToken?: string | null;
  leadStageKey?: string | null;
  purchaseOnOrder?: boolean;
  defaultCurrency?: string;
  testEventCode?: string | null;
  attributionWindowDays?: number;
}

const DEFAULTS = {
  enabled: false,
  datasetId: null,
  accessTokenEnc: null,
  leadStageKey: null,
  purchaseOnOrder: true,
  defaultCurrency: "JOD",
  testEventCode: null,
  attributionWindowDays: 7,
};

const bad = (message: string) => new BadRequestException({ statusCode: 400, message });
const isUnique = (e: unknown) => (e as { code?: string })?.code === "P2002";
const num = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(String(v));
  return Number.isFinite(n) ? n : null;
};

interface Prepared {
  status: "queued" | "skipped";
  reason: CapiSkipReason | null;
  eventId: string;
  conversationId: string | null;
  adReferralId: string | null;
  orderId: string | null;
  payload: Record<string, unknown>;
}

/**
 * respond.io parity — the Meta Conversions API outbox (business messaging).
 *  - `enqueue` stores one row per (workspace, eventName, eventId) — a repeat is
 *    a no-op — with the event payload built at queue time, or `skipped` with
 *    the reason (CAPI off, no dataset/token, no Meta identity, Meta's
 *    WhatsApp click rule);
 *  - the worker (`processDue`, run every minute) claims due rows with a
 *    guarded update, POSTs `/{dataset}/events` and retries 1m, 5m, 30m, 2h,
 *    12h, then marks the row `dead`; each outcome is recorded on the timeline;
 *  - a lifecycle move into `leadStageKey` queues a Lead.
 */
@Injectable()
export class CapiService implements CapiServiceContract {
  private readonly log = new Logger(CapiService.name);
  private readonly fetchImpl: CapiFetch;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly events?: ConversationEventsService,
    @Optional() @Inject(CAPI_FETCH) fetchImpl?: CapiFetch,
  ) {
    this.fetchImpl = fetchImpl ?? ((url, init) => fetch(url, init));
  }

  // ── settings ────────────────────────────────────────────────────────────

  getSettings(workspaceId: string): Promise<CapiSettings | null> {
    return this.prisma.capiSettings.findUnique({ where: { workspaceId } });
  }

  async settingsDto(workspaceId: string): Promise<CapiSettingsDto> {
    const s = await this.getSettings(workspaceId);
    const source = await this.tokenSource(workspaceId, s);
    return {
      enabled: s?.enabled ?? DEFAULTS.enabled,
      datasetId: s?.datasetId ?? null,
      hasToken: source !== null,
      tokenSource: source,
      leadStageKey: s?.leadStageKey ?? null,
      purchaseOnOrder: s?.purchaseOnOrder ?? DEFAULTS.purchaseOnOrder,
      defaultCurrency: s?.defaultCurrency ?? DEFAULTS.defaultCurrency,
      testEventCode: s?.testEventCode ?? null,
      attributionWindowDays: s?.attributionWindowDays ?? DEFAULTS.attributionWindowDays,
      updatedAt: s?.updatedAt ? s.updatedAt.toISOString() : null,
    };
  }

  async updateSettings(workspaceId: string, body: CapiSettingsInput): Promise<CapiSettingsDto> {
    const b = (body ?? {}) as Record<string, unknown>;
    const data: Record<string, unknown> = {};
    if (b.enabled !== undefined) {
      if (typeof b.enabled !== "boolean") throw bad("capi.enabled_invalid");
      data.enabled = b.enabled;
    }
    if (b.purchaseOnOrder !== undefined) {
      if (typeof b.purchaseOnOrder !== "boolean") throw bad("capi.purchase_on_order_invalid");
      data.purchaseOnOrder = b.purchaseOnOrder;
    }
    if (b.datasetId !== undefined) {
      const v = b.datasetId === null || b.datasetId === "" ? null : String(b.datasetId).trim();
      if (v !== null && !DATASET_ID.test(v)) throw bad("capi.dataset_invalid");
      data.datasetId = v;
    }
    if (b.accessToken !== undefined) {
      const v = b.accessToken === null ? "" : String(b.accessToken).trim();
      if (v.length > 1024) throw bad("capi.token_invalid");
      data.accessTokenEnc = v ? encryptMetaAdsToken(v) : null;
    }
    if (b.leadStageKey !== undefined) {
      const v = b.leadStageKey === null || b.leadStageKey === "" ? null : String(b.leadStageKey).trim();
      if (v !== null && (v.length > 64 || !/^[\w-]+$/u.test(v))) throw bad("capi.lead_stage_invalid");
      data.leadStageKey = v;
    }
    if (b.defaultCurrency !== undefined) {
      const v = String(b.defaultCurrency ?? "").trim().toUpperCase();
      if (!CURRENCY.test(v)) throw bad("capi.currency_invalid");
      data.defaultCurrency = v;
    }
    if (b.testEventCode !== undefined) {
      const v = b.testEventCode === null || b.testEventCode === "" ? null : String(b.testEventCode).trim();
      if (v !== null && !TEST_CODE.test(v)) throw bad("capi.test_code_invalid");
      data.testEventCode = v;
    }
    if (b.attributionWindowDays !== undefined) {
      const v = Number(b.attributionWindowDays);
      if (!WINDOWS.has(v)) throw bad("capi.window_invalid");
      data.attributionWindowDays = v;
    }
    await this.prisma.capiSettings.upsert({
      where: { workspaceId },
      create: { workspaceId, ...DEFAULTS, ...data } as Prisma.CapiSettingsUncheckedCreateInput,
      update: data,
    });
    return this.settingsDto(workspaceId);
  }

  /** The token to send with, from the CAPI settings, else the Meta Ads connection. */
  private async resolveToken(workspaceId: string, s: CapiSettings | null): Promise<string | null> {
    const own = readMetaAdsToken(s?.accessTokenEnc ?? null);
    if (own) return own;
    const conn = await this.prisma.metaAdsConnection.findUnique({ where: { workspaceId }, select: { tokenEnc: true } });
    return readMetaAdsToken(conn?.tokenEnc ?? null);
  }

  private async tokenSource(workspaceId: string, s: CapiSettings | null): Promise<"settings" | "meta_ads" | null> {
    if (readMetaAdsToken(s?.accessTokenEnc ?? null)) return "settings";
    const conn = await this.prisma.metaAdsConnection.findUnique({ where: { workspaceId }, select: { tokenEnc: true } });
    return readMetaAdsToken(conn?.tokenEnc ?? null) ? "meta_ads" : null;
  }

  // ── enqueue ─────────────────────────────────────────────────────────────

  /** Contract: the outbox row, or null when it was stored as skipped (or the contact is unknown). */
  async enqueue(workspaceId: string, input: EnqueueInput): Promise<{ id: string; status: string } | null> {
    const row = await this.enqueueRow(workspaceId, input);
    return row && row.status !== "skipped" ? { id: row.id, status: row.status } : null;
  }

  /** Like `enqueue`, but returns skipped rows too (with the reason). */
  async enqueueRow(
    workspaceId: string,
    input: EnqueueInput,
    now: Date = new Date(),
  ): Promise<{ id: string; status: string; reason: string | null } | null> {
    const settings = await this.getSettings(workspaceId);
    const prep = await this.prepare(workspaceId, input, settings, now);
    if (!prep) return null;
    const key = { workspaceId, eventName: input.eventName, eventId: prep.eventId };
    const existing = await this.prisma.capiEvent.findUnique({ where: { workspaceId_eventName_eventId: key } });
    if (existing) return { id: existing.id, status: existing.status, reason: existing.error };
    try {
      const row = await this.prisma.capiEvent.create({
        data: {
          ...key,
          orderId: prep.orderId,
          contactId: input.contactId,
          conversationId: prep.conversationId,
          adReferralId: prep.adReferralId,
          payload: prep.payload as Prisma.InputJsonValue,
          status: prep.status,
          error: prep.reason,
          nextAttemptAt: now,
        },
      });
      return { id: row.id, status: row.status, reason: row.error };
    } catch (e) {
      if (!isUnique(e)) throw e;
      const again = await this.prisma.capiEvent.findUnique({ where: { workspaceId_eventName_eventId: key } });
      if (!again) throw e;
      return { id: again.id, status: again.status, reason: again.error };
    }
  }

  /** Resolves the conversation, referral and event id and builds the event (or the skip reason). */
  private async prepare(workspaceId: string, input: EnqueueInput, settings: CapiSettings | null, now: Date): Promise<Prepared | null> {
    const contact = await this.prisma.contact.findFirst({
      where: { id: input.contactId, workspaceId },
      select: { id: true, phone: true, email: true, externalSource: true, externalId: true, lastAdReferralId: true },
    });
    if (!contact) return null;
    const order = input.orderId
      ? await this.prisma.order.findFirst({
          where: { id: input.orderId, workspaceId },
          select: { id: true, publicId: true, value: true, currency: true, conversationId: true, adReferralId: true },
        })
      : null;

    let conversationId = input.conversationId ?? order?.conversationId ?? null;
    let conversation = conversationId
      ? await this.prisma.conversation.findFirst({
          where: { id: conversationId, workspaceId },
          select: { id: true, channel: true, channelId: true },
        })
      : null;
    if (!conversation) {
      conversation = await this.prisma.conversation.findFirst({
        where: { workspaceId, contactId: contact.id, channel: { in: META_CHANNELS } },
        orderBy: { updatedAt: "desc" },
        select: { id: true, channel: true, channelId: true },
      });
    }
    conversationId = conversation?.id ?? null;

    let adReferralId: string | null = order ? order.adReferralId : null;
    if (!order) {
      const latest = conversationId
        ? await this.prisma.adReferral.findFirst({
            where: { workspaceId, conversationId },
            orderBy: { referredAt: "desc" },
            select: { id: true },
          })
        : null;
      adReferralId = latest?.id ?? contact.lastAdReferralId ?? null;
    }
    const referral = adReferralId
      ? await this.prisma.adReferral.findFirst({
          where: { id: adReferralId, workspaceId },
          select: { id: true, ctwaClid: true, referredAt: true },
        })
      : null;

    const eventId =
      input.eventId ??
      (input.eventName === "Purchase"
        ? (order?.publicId ?? `purchase:${randomUUID()}`)
        : `lead:${contact.id}:${adReferralId ?? "none"}`);
    const value = input.value ?? num(order?.value);
    const currency = (input.currency ?? order?.currency ?? settings?.defaultCurrency ?? "JOD").toUpperCase();
    const base = { eventId, conversationId, adReferralId, orderId: order?.id ?? input.orderId ?? null };
    const skip = (reason: CapiSkipReason): Prepared => ({
      ...base,
      status: "skipped",
      reason,
      payload: { reason, eventName: input.eventName, value, currency },
    });

    if (!settings?.enabled) return skip("capi_disabled");
    if (!settings.datasetId) return skip("no_dataset");
    if (!(await this.resolveToken(workspaceId, settings))) return skip("no_token");
    if (!conversation) return skip("no_conversation");
    const channel = messagingChannelOf(conversation.channel);
    if (!channel) return skip("unsupported_channel");
    const ident = await this.identity(workspaceId, channel, conversation.channelId, contact, referral, now);
    if (!ident.ok) return skip(ident.reason);
    const event = buildServerEvent({ eventName: input.eventName, eventId, at: now, channel, userData: ident.userData, value, currency });
    return { ...base, status: "queued", reason: null, payload: event as unknown as Record<string, unknown> };
  }

  private async identity(
    workspaceId: string,
    channel: MessagingChannel,
    channelId: string | null,
    contact: { phone: string | null; email: string | null; externalSource: string | null; externalId: string | null },
    referral: { ctwaClid: string | null; referredAt: Date } | null,
    now: Date,
  ) {
    const channelRow = channelId
      ? await this.prisma.channel.findFirst({
          where: { id: channelId, workspaceId },
          select: { provider: true, externalId: true, config: true },
        })
      : null;
    const conn =
      channel === "messenger"
        ? await this.prisma.metaAdsConnection.findUnique({ where: { workspaceId }, select: { pageId: true } })
        : null;
    return buildUserData({ channel, channelRow, contact, referral, fallbackPageId: conn?.pageId ?? null, eventEnd: now });
  }

  // ── worker ──────────────────────────────────────────────────────────────

  /** One outbox pass: claim due rows (guarded update) and send each. Returns how many were sent. */
  async processDue(now: Date = new Date(), limit = 50): Promise<{ claimed: number; sent: number }> {
    const due = await this.prisma.capiEvent.findMany({
      where: { status: { in: ["queued", "failed", "sending"] }, nextAttemptAt: { lte: now } },
      orderBy: { nextAttemptAt: "asc" },
      take: limit,
      select: { id: true, status: true, attempts: true, nextAttemptAt: true },
    });
    let claimed = 0;
    let sent = 0;
    for (const row of due) {
      const won = await this.prisma.capiEvent.updateMany({
        where: { id: row.id, status: row.status, attempts: row.attempts, nextAttemptAt: row.nextAttemptAt },
        data: { status: "sending", nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
      });
      if (won.count !== 1) continue;
      claimed++;
      try {
        if ((await this.attempt(row.id, now)) === "sent") sent++;
      } catch (e) {
        this.log.warn(`capi attempt ${row.id} threw: ${(e as Error).message}`);
      }
    }
    return { claimed, sent };
  }

  /** Sends one claimed row and records the outcome. */
  private async attempt(id: string, now: Date): Promise<"sent" | "failed" | "dead" | "skipped"> {
    const row = await this.prisma.capiEvent.findUnique({ where: { id } });
    if (!row) return "skipped";
    const settings = await this.getSettings(row.workspaceId);
    if (!settings?.enabled) {
      await this.prisma.capiEvent.update({ where: { id }, data: { status: "skipped", error: "capi_disabled" } });
      return "skipped";
    }
    const token = await this.resolveToken(row.workspaceId, settings);
    const result =
      !settings.datasetId || !token
        ? { code: null, body: null, error: !settings.datasetId ? "no_dataset" : "no_token" }
        : await this.post(settings.datasetId, token, eventsBody([row.payload as unknown as CapiServerEvent], settings.testEventCode));
    const attempts = row.attempts + 1;
    const responseBody = result.body === null ? Prisma.DbNull : (result.body as Prisma.InputJsonValue);
    if (!result.error) {
      await this.prisma.capiEvent.update({
        where: { id },
        data: { status: "sent", attempts, sentAt: now, responseCode: result.code, responseBody, error: null },
      });
      await this.recordOutcome(row, "capi_sent", "sent");
      return "sent";
    }
    const next = nextAttemptAfter(attempts, now);
    await this.prisma.capiEvent.update({
      where: { id },
      data: {
        status: next ? "failed" : "dead",
        attempts,
        nextAttemptAt: next ?? now,
        responseCode: result.code,
        responseBody,
        error: result.error.slice(0, 500),
      },
    });
    if (!next) await this.recordOutcome(row, "capi_failed", "dead");
    return next ? "failed" : "dead";
  }

  private async recordOutcome(row: CapiEvent, type: "capi_sent" | "capi_failed", status: string) {
    if (!row.conversationId || !this.events) return;
    const custom = (row.payload as { custom_data?: { value?: number; currency?: string } } | null)?.custom_data;
    await this.events.record({
      workspaceId: row.workspaceId,
      conversationId: row.conversationId,
      contactId: row.contactId,
      type,
      actor: { type: "system" },
      data: { eventName: row.eventName, value: custom?.value ?? null, currency: custom?.currency ?? null, status, capiEventId: row.id },
    });
  }

  /** POST `/{dataset}/events`. Never throws; the token is in the body (never the URL) and scrubbed from errors. */
  private async post(
    datasetId: string,
    token: string,
    body: Record<string, unknown>,
  ): Promise<{ code: number | null; body: unknown; error: string | null }> {
    const url = `${metaGraphBase()}/${graphVersion()}/${datasetId}/events`;
    const scrub = (s: string) => s.split(token).join("[token]");
    try {
      const res = await this.fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, access_token: token }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { raw: scrub(text).slice(0, 2000) };
      }
      const graphErr = (parsed as { error?: { message?: string; code?: number } } | null)?.error;
      if (!res.ok || graphErr) {
        const msg = graphErr?.message ? `${graphErr.code ?? res.status}: ${graphErr.message}` : `http_${res.status}`;
        return { code: res.status, body: parsed, error: scrub(msg) };
      }
      return { code: res.status, body: parsed, error: null };
    } catch (e) {
      return { code: null, body: null, error: scrub(`network: ${(e as Error).message ?? "error"}`) };
    }
  }

  // ── monitoring ──────────────────────────────────────────────────────────

  async listEvents(workspaceId: string, q: { status?: string; page?: string | number; pageSize?: string | number } = {}) {
    const page = Math.max(1, Math.floor(Number(q.page) || 1));
    const pageSize = Math.min(100, Math.max(1, Math.floor(Number(q.pageSize) || 25)));
    const status = q.status && (CAPI_STATUSES as readonly string[]).includes(q.status) ? q.status : undefined;
    const where = { workspaceId, ...(status ? { status } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.capiEvent.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.capiEvent.count({ where }),
    ]);
    const contactIds = [...new Set(rows.map((r) => r.contactId).filter((x): x is string => !!x))];
    const contacts = contactIds.length
      ? await this.prisma.contact.findMany({ where: { workspaceId, id: { in: contactIds } }, select: { id: true, name: true } })
      : [];
    const names = new Map(contacts.map((c) => [c.id, c.name]));
    return { items: rows.map((r) => shapeCapiEvent(r, names.get(r.contactId ?? "") ?? null)), total, page, pageSize };
  }

  /**
   * Manual retry: a failed / dead row goes back to `queued` with a fresh
   * backoff and is sent now; a skipped row is re-evaluated (the settings or
   * identity may have been fixed). A sent row is never re-sent.
   */
  async retry(workspaceId: string, id: string, now: Date = new Date()) {
    const row = await this.prisma.capiEvent.findFirst({ where: { id, workspaceId } });
    if (!row) throw new NotFoundException({ statusCode: 404, message: "capi.not_found" });
    if (row.status === "sent") throw bad("capi.already_sent");
    if (row.status === "sending") throw bad("capi.in_flight");
    if (row.status === "skipped") {
      const p = (row.payload ?? {}) as { value?: number | null; currency?: string | null };
      const prep = await this.prepare(
        workspaceId,
        {
          eventName: row.eventName as CapiEventName,
          contactId: row.contactId ?? "",
          conversationId: row.conversationId,
          orderId: row.orderId,
          value: p.value ?? null,
          currency: p.currency ?? null,
          eventId: row.eventId,
        },
        await this.getSettings(workspaceId),
        now,
      );
      if (!prep || prep.status === "skipped") {
        await this.prisma.capiEvent.update({ where: { id }, data: { error: prep?.reason ?? "no_meta_identity" } });
        return this.shapeOne(workspaceId, id);
      }
      await this.prisma.capiEvent.update({
        where: { id },
        data: {
          status: "queued",
          error: null,
          attempts: 0,
          nextAttemptAt: now,
          payload: prep.payload as Prisma.InputJsonValue,
          conversationId: prep.conversationId,
          adReferralId: prep.adReferralId,
        },
      });
    } else {
      await this.prisma.capiEvent.update({ where: { id }, data: { status: "queued", attempts: 0, nextAttemptAt: now } });
    }
    const claimed = await this.prisma.capiEvent.updateMany({
      where: { id, status: "queued" },
      data: { status: "sending", nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
    });
    if (claimed.count === 1) await this.attempt(id, now);
    return this.shapeOne(workspaceId, id);
  }

  private async shapeOne(workspaceId: string, id: string) {
    const row = await this.prisma.capiEvent.findFirst({ where: { id, workspaceId } });
    if (!row) throw new NotFoundException({ statusCode: 404, message: "capi.not_found" });
    return shapeCapiEvent(row, null);
  }

  /**
   * "Send test event": a Purchase with the test event code (body or settings),
   * built from a recent Meta conversation when one has an identity, else a
   * placeholder WhatsApp identity. Returns Meta's answer; writes no outbox row.
   */
  async sendTest(
    workspaceId: string,
    body: { testEventCode?: string | null; value?: number; currency?: string; conversationId?: string | null } = {},
    now: Date = new Date(),
  ) {
    const settings = await this.getSettings(workspaceId);
    if (!settings?.datasetId) throw bad("capi.not_configured");
    const token = await this.resolveToken(workspaceId, settings);
    if (!token) throw bad("capi.no_token");
    const code = (body.testEventCode ?? settings.testEventCode ?? "").trim();
    if (!TEST_CODE.test(code)) throw bad("capi.test_code_required");
    const value = Number.isFinite(Number(body.value)) && Number(body.value) > 0 ? Number(body.value) : 1;
    const currency = String(body.currency ?? settings.defaultCurrency ?? "JOD").toUpperCase();

    const found = await this.testIdentity(workspaceId, body.conversationId ?? null, now);
    const synthetic = !found;
    const channel: MessagingChannel = found?.channel ?? "whatsapp";
    const userData = found?.userData ?? { ph: [sha256(normalizePhone("962790000000")!)] };
    const event = buildServerEvent({ eventName: "Purchase", eventId: `test:${randomUUID()}`, at: now, channel, userData, value, currency });
    const res = await this.post(settings.datasetId, token, eventsBody([event], code));
    return { ok: !res.error, status: res.code, response: res.body, error: res.error, event, synthetic, testEventCode: code };
  }

  private async testIdentity(workspaceId: string, conversationId: string | null, now: Date) {
    const convs = await this.prisma.conversation.findMany({
      where: { workspaceId, ...(conversationId ? { id: conversationId } : { channel: { in: META_CHANNELS } }) },
      orderBy: { updatedAt: "desc" },
      take: 25,
      select: { id: true, channel: true, channelId: true, contactId: true },
    });
    for (const c of convs) {
      const channel = messagingChannelOf(c.channel);
      if (!channel) continue;
      const contact = await this.prisma.contact.findFirst({
        where: { id: c.contactId, workspaceId },
        select: { phone: true, email: true, externalSource: true, externalId: true },
      });
      if (!contact) continue;
      const referral =
        channel === "whatsapp"
          ? await this.prisma.adReferral.findFirst({
              where: { workspaceId, conversationId: c.id, ctwaClid: { not: null } },
              orderBy: { referredAt: "desc" },
              select: { ctwaClid: true, referredAt: true },
            })
          : null;
      // A test ignores the 7-day click window (Meta does not attribute test events).
      const ident = await this.identity(workspaceId, channel, c.channelId, contact, referral ? { ...referral, referredAt: now } : null, now);
      if (ident.ok) return { channel, userData: ident.userData };
    }
    return null;
  }

  // ── Lead on lifecycle ───────────────────────────────────────────────────

  /** A move into the configured Lead stage queues one Lead per contact and ad touch. Never throws. */
  @OnEvent(WORKFLOW_TRIGGER_EVENT, { async: true })
  async onWorkflowTrigger(evt: WorkflowTriggerEvent): Promise<void> {
    try {
      if (evt?.triggerType !== "lifecycle_updated") return;
      const p = (evt.payload ?? {}) as { to?: unknown; contact?: { id?: unknown }; conversation?: { id?: unknown } | null };
      const contactId = typeof p.contact?.id === "string" ? p.contact.id : null;
      if (!contactId || typeof p.to !== "string") return;
      const settings = await this.getSettings(evt.workspaceId);
      if (!settings?.enabled || !settings.leadStageKey || settings.leadStageKey !== p.to) return;
      const conversationId = typeof p.conversation?.id === "string" ? p.conversation.id : null;
      await this.enqueue(evt.workspaceId, { eventName: "Lead", contactId, conversationId });
    } catch (e) {
      this.log.warn(`lead enqueue failed ws=${evt?.workspaceId}: ${(e as Error).message}`);
    }
  }
}

export function shapeCapiEvent(r: CapiEvent, contactName: string | null) {
  const p = (r.payload ?? {}) as {
    custom_data?: { value?: number; currency?: string };
    messaging_channel?: string;
    value?: number | null;
    currency?: string | null;
  };
  return {
    id: r.id,
    eventName: r.eventName,
    eventId: r.eventId,
    status: r.status,
    reason: r.status === "skipped" ? r.error : null,
    error: r.status === "skipped" ? null : r.error,
    attempts: r.attempts,
    nextAttemptAt: r.status === "failed" ? r.nextAttemptAt.toISOString() : null,
    responseCode: r.responseCode,
    response: r.responseBody ?? null,
    sentAt: r.sentAt ? r.sentAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
    orderId: r.orderId,
    contactId: r.contactId,
    contactName,
    conversationId: r.conversationId,
    channel: p.messaging_channel ?? null,
    value: p.custom_data?.value ?? p.value ?? null,
    currency: p.custom_data?.currency ?? p.currency ?? null,
  };
}
