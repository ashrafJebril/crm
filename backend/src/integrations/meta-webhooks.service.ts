import { aiOnForNewConversation } from "../agent/answer-all";
import { BadRequestException, Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma } from "@prisma/client";
import { AdReferralService } from "../ad-attribution/ad-referral.service";
import { MediaService } from "../media/media.service";
import { PrismaService } from "../prisma/prisma.service";
import { RealtimeService } from "../realtime/realtime.service";
import { WORKFLOW_TRIGGER_EVENT, type WorkflowTriggerEvent } from "../workflows/workflow-events";
import { CONVERSATION_STATE, type ConversationStateContract } from "../parity/parity-contracts";
import { WebhookRawService, type RawRunContext } from "../webhook-raw/webhook-raw.service";
import { mapDmMessage, type MessageAttachment, type MetaDmMessage } from "../common/meta-attachments";
import { rehostAttachments, type FetchLike } from "../common/meta-media";
import { insertOnceByMid } from "../common/meta-dedupe";
import { normalizeReaction } from "./message-reaction";

/**
 * Meta sends Facebook Page and Instagram Business webhook events to the single
 * app-level callback URL configured in the Meta dashboard. Both products share
 * one verify token + one HMAC secret (the app's secret). We dispatch on
 * `payload.object` (`page` vs `instagram`) and route each entry to the matching
 * Integration row by Page ID / IG User ID.
 *
 * respond.io parity (parity:meta):
 * - every body is stored raw first (WebhookEventRaw) and can be replayed;
 * - customer messages keep every attachment as structured `attachments`, with
 *   the media re-hosted (Meta CDN URLs expire) and a meaningful body;
 * - echoes (the Page/IG account writing from Meta's own apps) are stored as
 *   outgoing `human` messages, never bump unread, never wake the AI or a
 *   workflow, and an echo-only thread is created closed;
 * - reactions, reads and deliveries update the stored messages;
 * - a standalone ad referral (a click into an existing thread with no
 *   message) is attached to the sender's next message within 30 minutes;
 * - every stored customer message goes through CONVERSATION_STATE.onInbound
 *   (blocked contacts: no unread bump, no workflow trigger);
 * - inserts are race-safe per mid (advisory lock, see meta-dedupe.ts).
 */

type DmChannel = "facebook" | "instagram";

interface MessagingEvent {
  sender?: { id: string };
  recipient?: { id: string };
  timestamp?: number;
  message?: MetaDmMessage & {
    mid: string;
    is_echo?: boolean;
    app_id?: number | string;
    /** Click-to-Messenger / click-to-Instagram ad referral (on the message the click opened). */
    referral?: unknown;
  };
  /** `message_reactions`. */
  reaction?: { mid?: string; action?: string; emoji?: string; reaction?: string };
  /** Messenger: `{watermark}`; Instagram: `{mid}`. */
  read?: { watermark?: number; mid?: string };
  delivery?: { mids?: string[]; watermark?: number };
  postback?: { mid?: string; title?: string; payload?: string; referral?: unknown };
  /** Standalone `messaging_referrals` (no message). */
  referral?: unknown;
}

interface WebhookEntry {
  id: string; // Page ID for object=page, IG User ID for object=instagram
  time?: number;
  messaging?: MessagingEvent[];
  changes?: Array<{ field?: string; value?: unknown }>;
}

interface WebhookPayload {
  object?: string;
  entry?: WebhookEntry[];
}

/** The message row a webhook event created. */
interface StoredMessage {
  conversationId: string;
  messageId: string;
  at: Date;
  created: boolean;
}

/** How long a standalone ad referral waits for the sender's next message. */
export const STANDALONE_REFERRAL_MS = 30 * 60 * 1000;
const OUTBOUND = ["human", "ai"];

@Injectable()
export class MetaWebhooksService {
  private readonly log = new Logger(MetaWebhooksService.name);
  /** Specs replace it; production uses global fetch. */
  fetchImpl?: FetchLike;

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    @Optional() private readonly adReferrals?: AdReferralService,
    @Optional() private readonly media?: MediaService,
    @Optional() private readonly raw?: WebhookRawService,
    @Optional() @Inject(CONVERSATION_STATE) private readonly state?: ConversationStateContract,
    @Optional() private readonly events?: EventEmitter2,
  ) {
    this.raw?.register("meta_page", (p, ctx) => this.process(p as WebhookPayload, ctx));
  }

  /** Meta's GET handshake. Mode must be "subscribe" and the verify_token must
   *  match what we'll paste into the Meta app dashboard. */
  verify(mode: string, token: string, challenge: string) {
    if (mode !== "subscribe") throw new BadRequestException("Bad mode");
    const expected = process.env.META_VERIFY_TOKEN;
    if (!expected) {
      this.log.warn("META_VERIFY_TOKEN not configured; refusing webhook verify");
      throw new BadRequestException("Verify token not configured");
    }
    if (token !== expected) throw new BadRequestException("Verify token mismatch");
    return challenge;
  }

  /** The webhook: store the body raw, process it, mark it. */
  async handle(payload: WebhookPayload) {
    if (!this.raw) return this.process(payload, { workspaceIds: new Set(), replay: false });
    return this.raw.run("meta_page", payload, (ctx) => this.process(payload, ctx));
  }

  /** Processing only (the replay path calls this directly). Idempotent per mid. */
  async process(payload: WebhookPayload, ctx: RawRunContext = { workspaceIds: new Set(), replay: false }) {
    if (!payload?.object || !payload.entry) return { ok: true, skipped: true };
    let processed = 0;
    for (const entry of payload.entry) {
      if (payload.object === "page") {
        processed += await this.handleEntry(entry, "facebook", ctx);
      } else if (payload.object === "instagram") {
        processed += await this.handleEntry(entry, "instagram", ctx);
      } else {
        this.log.debug(`Unhandled webhook object=${payload.object}`);
      }
    }
    return { ok: true, processed };
  }

  // ─── Entries (Page = Messenger + feed, Instagram = DMs + comments) ────────
  private async handleEntry(entry: WebhookEntry, channel: DmChannel, ctx: RawRunContext): Promise<number> {
    const ownId = entry.id;
    const integ = await this.prisma.integration.findFirst({
      where: { platform: channel, pageId: ownId },
    });
    if (!integ) {
      this.log.warn(`Webhook for unknown ${channel === "facebook" ? "FB page" : "IG user"}=${ownId}`);
      return 0;
    }
    ctx.workspaceIds.add(integ.workspaceId);
    let count = 0;
    for (const m of entry.messaging ?? []) {
      // A failure answers non-200 (Meta retries the batch; every insert
      // dedupes on its mid) and the raw row keeps the error for replay.
      await this.dispatch(integ.workspaceId, channel, ownId, m);
      count += 1;
    }
    // Feed / comment changes are logged only (a follow-up mirrors them).
    for (const ch of entry.changes ?? []) {
      this.log.debug(`${channel} ${ownId} change field=${ch.field}`);
      count += 1;
    }
    await this.prisma.integration.update({
      where: { id: integ.id },
      data: { lastFetchedAt: new Date() },
    });
    return count;
  }

  private async dispatch(workspaceId: string, channel: DmChannel, ownId: string, evt: MessagingEvent): Promise<void> {
    if (evt.message) {
      if (evt.message.is_echo || evt.sender?.id === ownId) return this.ingestEcho(workspaceId, channel, ownId, evt);
      return this.ingestInbound(workspaceId, channel, ownId, evt);
    }
    if (evt.postback) {
      // A button tap: what the customer tapped is what they said.
      const mid = evt.postback.mid ?? `postback:${evt.sender?.id ?? "?"}:${evt.timestamp ?? Date.now()}`;
      return this.ingestInbound(workspaceId, channel, ownId, {
        ...evt,
        message: { mid, text: evt.postback.title ?? evt.postback.payload ?? "[postback]", referral: evt.postback.referral },
      });
    }
    if (evt.reaction) return this.applyReaction(workspaceId, channel, ownId, evt);
    if (evt.read) return this.applyRead(workspaceId, channel, evt);
    if (evt.delivery) return this.applyDelivery(workspaceId, channel, evt);
    if (evt.referral) {
      // Kept in WebhookEventRaw; the sender's next message picks it up.
      this.log.debug(`${channel} standalone referral from ${evt.sender?.id ?? "?"} kept for the next message`);
    }
  }

  // ─── Customer messages ────────────────────────────────────────────────────
  private async ingestInbound(workspaceId: string, channel: DmChannel, ownId: string, evt: MessagingEvent): Promise<void> {
    const senderId = evt.sender?.id;
    const message = evt.message;
    if (!senderId || !message?.mid) return;
    // Cheap redelivery check before any download (the insert re-checks under a lock).
    if (await this.seen(workspaceId, message.mid)) return;

    const contact = await this.prisma.contact.upsert({
      where: { workspaceId_externalSource_externalId: { workspaceId, externalSource: channel, externalId: senderId } },
      create: {
        workspaceId,
        name: channel === "facebook" ? "Facebook user" : `IG ${senderId.slice(-6)}`,
        industry: channel === "facebook" ? "social" : "instagram",
        lifecycle: "lead",
        source: channel,
        lastSeen: "now",
        externalSource: channel,
        externalId: senderId,
      },
      update: { lastSeen: "now" },
    });

    const { attachments, body } = mapDmMessage(message);
    const attach = await rehostAttachments(this.media, workspaceId, attachments, {
      fileStem: `${channel}-${message.mid}`.slice(0, 120),
      fetchImpl: this.fetchImpl,
    });
    const at = eventTime(evt.timestamp);
    const stored = await this.storeMessage({
      workspaceId,
      contactId: contact.id,
      channel,
      from: "them",
      body,
      at,
      mid: message.mid,
      attachments,
      attach,
    });
    if (!stored) return; // a concurrent duplicate won the race

    // The ad referral: on the message itself, else a standalone click shortly before.
    let referral: unknown = message.referral ?? null;
    if (referral === null) referral = await this.pendingReferral(workspaceId, senderId, ownId, stored);

    const state = await this.onInbound(workspaceId, stored, {
      source: stored.created && referral !== null ? "ad" : "contact",
      firstMessage: body,
    });
    if (referral !== null) await this.captureReferral(workspaceId, contact.id, stored, referral);

    if (!state.blocked) {
      await this.prisma.conversation.update({
        where: { id: stored.conversationId },
        data: { unread: { increment: 1 } },
      });
    }
    this.realtime.emitToWorkspace(workspaceId, "inbox.activity", { channel, conversationId: stored.conversationId });
    if (!state.blocked) {
      this.events?.emit(WORKFLOW_TRIGGER_EVENT, {
        workspaceId,
        triggerType: "message_received",
        payload: {
          contact: { id: contact.id, name: contact.name },
          conversation: { id: stored.conversationId, channel },
          message: { id: stored.messageId, body },
        },
      } satisfies WorkflowTriggerEvent);
    }
  }

  // ─── Echoes (the business writing from Meta's own apps) ───────────────────
  private async ingestEcho(workspaceId: string, channel: DmChannel, ownId: string, evt: MessagingEvent): Promise<void> {
    const customerId = evt.recipient?.id;
    const message = evt.message;
    if (!customerId || customerId === ownId || !message?.mid) return;
    // A message we sent ourselves is already stored under its mid: skip its echo.
    if (await this.seen(workspaceId, message.mid)) return;

    const contact = await this.prisma.contact.upsert({
      where: { workspaceId_externalSource_externalId: { workspaceId, externalSource: channel, externalId: customerId } },
      create: {
        workspaceId,
        name: channel === "facebook" ? "Facebook user" : `IG ${customerId.slice(-6)}`,
        industry: channel === "facebook" ? "social" : "instagram",
        lifecycle: "lead",
        source: channel,
        lastSeen: "—",
        externalSource: channel,
        externalId: customerId,
      },
      // lastSeen tracks the customer: our own echo does not move it.
      update: {},
    });
    const { attachments, body } = mapDmMessage(message);
    const attach = await rehostAttachments(this.media, workspaceId, attachments, {
      fileStem: `${channel}-${message.mid}`.slice(0, 120),
      fetchImpl: this.fetchImpl,
    });
    const stored = await this.storeMessage({
      workspaceId,
      contactId: contact.id,
      channel,
      from: "human",
      body,
      at: eventTime(evt.timestamp),
      mid: message.mid,
      attachments,
      attach,
      echo: true,
    });
    if (!stored) return;
    this.realtime.emitToWorkspace(workspaceId, "inbox.activity", { channel, conversationId: stored.conversationId });
  }

  /**
   * Insert one message (and its conversation when there is none) once per mid.
   * New customer threads start with unread 0 (the caller bumps it unless the
   * contact is blocked); an echo-only thread is created closed (respond.io).
   */
  private async storeMessage(input: {
    workspaceId: string;
    contactId: string;
    channel: DmChannel;
    from: "them" | "human";
    body: string;
    at: Date;
    mid: string;
    attachments: MessageAttachment[];
    attach: string | null;
    echo?: boolean;
  }): Promise<StoredMessage | null> {
    const { workspaceId, at } = input;
    const preview = input.body.slice(0, 140);
    return insertOnceByMid(this.prisma, workspaceId, input.mid, async (tx) => {
      let conv = await tx.conversation.findFirst({
        where: { workspaceId, contactId: input.contactId, channel: input.channel },
        select: { id: true },
      });
      let created = false;
      if (!conv) {
        conv = await tx.conversation.create({
          data: {
            aiEnabled: await aiOnForNewConversation(this.prisma, workspaceId),
            workspaceId,
            contactId: input.contactId,
            unread: 0,
            pinned: false,
            lastAt: "now",
            lastFrom: input.from,
            preview,
            channel: input.channel,
            status: input.echo ? "closed" : "human",
            intent: "—",
            confidence: 0,
            ...(input.echo ? { openedSource: "echo", closedAt: at } : {}),
          },
          select: { id: true },
        });
        created = true;
      } else {
        await tx.conversation.update({
          where: { id: conv.id },
          data: { preview, lastAt: "now", lastFrom: input.from },
        });
      }
      const msg = await tx.message.create({
        data: {
          workspaceId,
          conversationId: conv.id,
          from: input.from,
          body: input.body,
          t: hhmm(at),
          createdAt: at,
          metaMessageId: input.mid,
          attach: input.attach,
          ...(input.attachments.length ? { attachments: input.attachments as unknown as Prisma.InputJsonValue } : {}),
          ...(input.echo ? { isEcho: true, deliveryStatus: "sent", deliveryStatusAt: at } : {}),
        },
        select: { id: true },
      });
      return { conversationId: conv.id, messageId: msg.id, at, created };
    });
  }

  private async seen(workspaceId: string, mid: string): Promise<boolean> {
    const row = await this.prisma.message.findFirst({
      where: { workspaceId, metaMessageId: mid },
      select: { id: true },
    });
    return !!row;
  }

  /** CONVERSATION_STATE.onInbound; absent or failing → not blocked. */
  private async onInbound(
    workspaceId: string,
    stored: StoredMessage,
    opts: { source: "ad" | "contact"; firstMessage: string },
  ): Promise<{ blocked: boolean }> {
    if (!this.state) return { blocked: false };
    try {
      return await this.state.onInbound(workspaceId, stored.conversationId, {
        created: stored.created,
        source: opts.source,
        messageId: stored.messageId,
        firstMessage: opts.firstMessage,
      });
    } catch (e) {
      this.log.warn(`onInbound failed conv=${stored.conversationId}: ${(e as Error)?.message ?? "error"}`);
      return { blocked: false };
    }
  }

  // ─── Ad referrals ─────────────────────────────────────────────────────────
  /**
   * A standalone referral (ad click into an existing thread, no message) from
   * this sender within 30 minutes, when this is the sender's first message
   * since that click. Null otherwise.
   */
  private async pendingReferral(
    workspaceId: string,
    senderId: string,
    ownId: string,
    stored: StoredMessage,
  ): Promise<unknown> {
    if (!this.raw || !this.adReferrals) return null;
    const hit = await this.raw.recentStandaloneReferral(senderId, ownId, new Date(stored.at.getTime() - STANDALONE_REFERRAL_MS));
    if (!hit) return null;
    const earlier = await this.prisma.message.count({
      where: {
        workspaceId,
        conversationId: stored.conversationId,
        from: "them",
        createdAt: { gte: hit.at },
        id: { not: stored.messageId },
      },
    });
    return earlier === 0 ? hit.referral : null;
  }

  /**
   * SP-15: a click-to-Messenger / click-to-Instagram-Direct ad referral on the
   * message just stored. A redelivered `mid` stores nothing and captures
   * nothing. Capture never throws into the webhook.
   */
  private async captureReferral(
    workspaceId: string,
    contactId: string,
    stored: StoredMessage,
    referral: unknown,
  ): Promise<void> {
    if (referral === undefined || referral === null || !this.adReferrals) return;
    const touch = await this.adReferrals.captureMetaDm(referral, {
      workspaceId,
      channelId: null,
      conversationId: stored.conversationId,
      contactId,
      messageId: stored.messageId,
      at: stored.at,
    });
    // The inbox refresh went out before capture: refresh again once the chip exists.
    if (touch?.firstTouch) {
      this.realtime.emitToWorkspace(workspaceId, "inbox.activity", { conversationId: stored.conversationId });
    }
  }

  // ─── Reactions, reads, deliveries ─────────────────────────────────────────
  /** SP-31: the customer's emoji reaction to a message (only the latest kept). */
  private async applyReaction(workspaceId: string, channel: DmChannel, ownId: string, evt: MessagingEvent): Promise<void> {
    const r = evt.reaction;
    if (!r?.mid || evt.sender?.id === ownId) return;
    const emoji = r.action === "unreact" ? null : normalizeReaction(r.emoji ?? r.reaction ?? null);
    if (emoji === undefined) return;
    const updated = await this.prisma.message.updateMany({
      where: { workspaceId, metaMessageId: r.mid },
      data: { reaction: emoji, reactionAt: emoji === null ? null : new Date() },
    });
    if (updated.count > 0) this.realtime.emitToWorkspace(workspaceId, "inbox.activity", { channel });
  }

  /** The customer's conversations on this channel (one in practice). */
  private async conversationIdsOf(workspaceId: string, channel: DmChannel, customerId: string | undefined): Promise<string[]> {
    if (!customerId) return [];
    const contact = await this.prisma.contact.findUnique({
      where: { workspaceId_externalSource_externalId: { workspaceId, externalSource: channel, externalId: customerId } },
      select: { id: true },
    });
    if (!contact) return [];
    const convs = await this.prisma.conversation.findMany({
      where: { workspaceId, contactId: contact.id, channel },
      select: { id: true },
    });
    return convs.map((c) => c.id);
  }

  /**
   * Messenger `read.watermark`: every outbound message up to the watermark is
   * read. Instagram `read.mid`: the outbound messages up to that one are read.
   * Statuses only move forward (a failed message stays failed).
   */
  private async applyRead(workspaceId: string, channel: DmChannel, evt: MessagingEvent): Promise<void> {
    const convIds = await this.conversationIdsOf(workspaceId, channel, evt.sender?.id);
    if (convIds.length === 0) return;
    let upTo: Date | null = null;
    if (typeof evt.read?.watermark === "number") upTo = new Date(evt.read.watermark);
    else if (evt.read?.mid) {
      const m = await this.prisma.message.findFirst({
        where: { workspaceId, metaMessageId: evt.read.mid, conversationId: { in: convIds } },
        select: { createdAt: true },
      });
      upTo = m?.createdAt ?? null;
    }
    if (!upTo || !Number.isFinite(upTo.getTime())) return;
    const updated = await this.prisma.message.updateMany({
      where: {
        workspaceId,
        conversationId: { in: convIds },
        from: { in: OUTBOUND },
        createdAt: { lte: upTo },
        OR: [{ deliveryStatus: null }, { deliveryStatus: { in: ["sent", "delivered"] } }],
      },
      data: { deliveryStatus: "read", deliveryStatusAt: eventTime(evt.timestamp) },
    });
    if (updated.count > 0) this.realtime.emitToWorkspace(workspaceId, "inbox.activity", { channel });
  }

  /** `delivery.mids` (and the watermark) → delivered, never over read/failed. */
  private async applyDelivery(workspaceId: string, channel: DmChannel, evt: MessagingEvent): Promise<void> {
    const d = evt.delivery!;
    const at = eventTime(evt.timestamp);
    const forward = { OR: [{ deliveryStatus: null }, { deliveryStatus: "sent" }] };
    let count = 0;
    const mids = (d.mids ?? []).filter((m) => typeof m === "string" && m);
    if (mids.length) {
      const r = await this.prisma.message.updateMany({
        where: { workspaceId, metaMessageId: { in: mids }, ...forward },
        data: { deliveryStatus: "delivered", deliveryStatusAt: at },
      });
      count += r.count;
    }
    if (typeof d.watermark === "number") {
      const convIds = await this.conversationIdsOf(workspaceId, channel, evt.sender?.id);
      if (convIds.length) {
        const r = await this.prisma.message.updateMany({
          where: {
            workspaceId,
            conversationId: { in: convIds },
            from: { in: OUTBOUND },
            createdAt: { lte: new Date(d.watermark) },
            ...forward,
          },
          data: { deliveryStatus: "delivered", deliveryStatusAt: at },
        });
        count += r.count;
      }
    }
    if (count > 0) this.realtime.emitToWorkspace(workspaceId, "inbox.activity", { channel });
  }
}

function eventTime(ts: number | undefined): Date {
  const d = ts ? new Date(ts) : new Date();
  return Number.isFinite(d.getTime()) ? d : new Date();
}

function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
