import { aiOnForNewConversation } from "../agent/answer-all";
import { BadRequestException, Injectable, Logger, Optional } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { RealtimeService } from "../realtime/realtime.service";
import { AdReferralService } from "../ad-attribution/ad-referral.service";

/**
 * Meta sends Facebook Page and Instagram Business webhook events to the single
 * app-level callback URL configured in the Meta dashboard. Both products share
 * one verify token + one HMAC secret (the app's secret). We dispatch on
 * `payload.object` (`page` vs `instagram`) and route each entry to the matching
 * Integration row by Page ID / IG User ID.
 *
 * Ad referrals (`{ ref, ad_id, source: "ADS", type, ads_context_data }`) reach
 * this callback in three places, and all three are read:
 *   - `messaging[].message.referral`: the first message of a thread an ad opened;
 *   - `messaging[].referral`: an ad click in a thread that already exists
 *     (the `messaging_referrals` field), with no message;
 *   - `messaging[].postback.referral`: a Get Started tap that came from an ad.
 */

/** Meta's Messenger / Instagram referral object; parsed defensively by AdReferralService. */
type MetaReferral = unknown;

interface PageMessagingEvent {
  sender?: { id: string };
  recipient?: { id: string };
  timestamp?: number;
  message?: {
    mid: string;
    text?: string;
    is_echo?: boolean;
    attachments?: Array<{ type?: string; payload?: { url?: string } }>;
    referral?: MetaReferral;
  };
  referral?: MetaReferral;
  postback?: { mid?: string; title?: string; payload?: string; referral?: MetaReferral };
}

interface IgMessagingEvent {
  sender?: { id: string };
  recipient?: { id: string };
  timestamp?: number;
  message?: {
    mid: string;
    text?: string;
    is_echo?: boolean;
    referral?: MetaReferral;
  };
  referral?: MetaReferral;
  postback?: { mid?: string; title?: string; payload?: string; referral?: MetaReferral };
}

interface WebhookEntry {
  id: string; // Page ID for object=page, IG User ID for object=instagram
  time?: number;
  messaging?: Array<PageMessagingEvent | IgMessagingEvent>;
  changes?: Array<{ field?: string; value?: unknown }>;
}

interface WebhookPayload {
  object?: string;
  entry?: WebhookEntry[];
}

@Injectable()
export class MetaWebhooksService {
  private readonly log = new Logger(MetaWebhooksService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    // Unit specs may build the service without it; then no referral is captured.
    @Optional() private readonly adReferrals?: AdReferralService,
  ) {}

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

  async handle(payload: WebhookPayload) {
    if (!payload?.object || !payload.entry) return { ok: true, skipped: true };
    let processed = 0;
    for (const entry of payload.entry) {
      if (payload.object === "page") {
        processed += await this.handlePageEntry(entry);
      } else if (payload.object === "instagram") {
        processed += await this.handleInstagramEntry(entry);
      } else {
        this.log.debug(`Unhandled webhook object=${payload.object}`);
      }
    }
    return { ok: true, processed };
  }

  // ─── Page (Facebook Messenger DMs + feed events) ───────────────────────
  private async handlePageEntry(entry: WebhookEntry): Promise<number> {
    const pageId = entry.id;
    const integ = await this.prisma.integration.findFirst({
      where: { platform: "facebook", pageId },
    });
    if (!integ) {
      this.log.warn(`Webhook for unknown FB page=${pageId}`);
      return 0;
    }
    let count = 0;
    for (const m of entry.messaging ?? []) {
      await this.ingestPageMessage(integ.workspaceId, pageId, m as PageMessagingEvent);
      count += 1;
    }
    // Feed changes (new posts, comments, reactions) — log for now so the
    // operator can see traffic; downstream upsert into Post/Comment tables
    // is a follow-up that mirrors the existing /posts and /comments
    // listing endpoints.
    for (const ch of entry.changes ?? []) {
      this.log.debug(`FB page=${pageId} change field=${ch.field}`);
      count += 1;
    }
    await this.prisma.integration.update({
      where: { id: integ.id },
      data: { lastFetchedAt: new Date() },
    });
    return count;
  }

  // ─── Instagram (DMs + comment/mention changes) ─────────────────────────
  private async handleInstagramEntry(entry: WebhookEntry): Promise<number> {
    const igUserId = entry.id;
    const integ = await this.prisma.integration.findFirst({
      where: { platform: "instagram", pageId: igUserId },
    });
    if (!integ) {
      this.log.warn(`Webhook for unknown IG user=${igUserId}`);
      return 0;
    }
    let count = 0;
    for (const m of entry.messaging ?? []) {
      await this.ingestInstagramMessage(
        integ.workspaceId,
        igUserId,
        m as IgMessagingEvent,
      );
      count += 1;
    }
    for (const ch of entry.changes ?? []) {
      this.log.debug(`IG user=${igUserId} change field=${ch.field}`);
      count += 1;
    }
    await this.prisma.integration.update({
      where: { id: integ.id },
      data: { lastFetchedAt: new Date() },
    });
    return count;
  }

  private async ingestPageMessage(
    workspaceId: string,
    pageId: string,
    evt: PageMessagingEvent,
  ) {
    const senderId = evt.sender?.id;
    if (!senderId) return;
    if (!evt.message?.mid) {
      await this.captureStandaloneReferral(workspaceId, "facebook", pageId, senderId, evt);
      return;
    }
    // Skip echoes of our own outbound sends (Meta replays them via webhook).
    if (evt.message.is_echo || senderId === pageId) return;

    const contact = await this.prisma.contact.upsert({
      where: {
        workspaceId_externalSource_externalId: {
          workspaceId,
          externalSource: "facebook",
          externalId: senderId,
        },
      },
      create: {
        workspaceId,
        name: "Facebook user",
        industry: "social",
        lifecycle: "lead",
        source: "facebook",
        lastSeen: "now",
        externalSource: "facebook",
        externalId: senderId,
      },
      update: { lastSeen: "now" },
    });

    const body = evt.message.text ?? "[attachment]";
    const stored = await this.appendInboundMessage({
      workspaceId,
      contactId: contact.id,
      channel: "facebook",
      body,
      timestamp: evt.timestamp,
      mid: evt.message.mid,
    });
    await this.captureMessageReferral(workspaceId, contact.id, stored, evt.message.referral);
    this.realtime.emitToWorkspace(workspaceId, "inbox.activity", {
      channel: "facebook",
    });
  }

  private async ingestInstagramMessage(
    workspaceId: string,
    igUserId: string,
    evt: IgMessagingEvent,
  ) {
    const senderId = evt.sender?.id;
    if (!senderId) return;
    if (!evt.message?.mid) {
      await this.captureStandaloneReferral(workspaceId, "instagram", igUserId, senderId, evt);
      return;
    }
    if (evt.message.is_echo || senderId === igUserId) return;

    const contact = await this.prisma.contact.upsert({
      where: {
        workspaceId_externalSource_externalId: {
          workspaceId,
          externalSource: "instagram",
          externalId: senderId,
        },
      },
      create: {
        workspaceId,
        name: `IG ${senderId.slice(-6)}`,
        industry: "instagram",
        lifecycle: "lead",
        source: "instagram",
        lastSeen: "now",
        externalSource: "instagram",
        externalId: senderId,
      },
      update: { lastSeen: "now" },
    });

    const body = evt.message.text ?? "[attachment]";
    const stored = await this.appendInboundMessage({
      workspaceId,
      contactId: contact.id,
      channel: "instagram",
      body,
      timestamp: evt.timestamp,
      mid: evt.message.mid,
    });
    await this.captureMessageReferral(workspaceId, contact.id, stored, evt.message.referral);
    this.realtime.emitToWorkspace(workspaceId, "inbox.activity", {
      channel: "instagram",
    });
  }

  /** The ad referral riding a stored message (a thread an ad just opened). Never throws. */
  private async captureMessageReferral(
    workspaceId: string,
    contactId: string,
    stored: StoredMessage | null,
    referral: MetaReferral,
  ): Promise<void> {
    if (!stored || !referral || !this.adReferrals) return;
    await this.adReferrals.captureMeta(referral, {
      workspaceId,
      channelId: stored.channelId,
      conversationId: stored.conversationId,
      contactId,
      messageId: stored.messageId,
      at: stored.at,
    });
  }

  /**
   * A referral with no message: an ad click in an existing thread
   * (`messaging[].referral`) or a Get Started tap from an ad
   * (`messaging[].postback.referral`). Stored as an ad touch of the thread
   * the customer already has here; it never creates a contact or a
   * conversation, so a thread we do not hold yet is left to its first
   * message. Meta sends no event id: the sender and the event time are the
   * redelivery key. Skips are logged as a key, without the payload.
   */
  private async captureStandaloneReferral(
    workspaceId: string,
    channel: "facebook" | "instagram",
    accountId: string,
    senderId: string,
    evt: PageMessagingEvent | IgMessagingEvent,
  ): Promise<void> {
    const referral = evt.referral ?? evt.postback?.referral;
    if (!referral || !this.adReferrals || senderId === accountId) return;
    const skip = (key: string) => this.log.warn(`${channel} referral skipped: ${key}`);
    const at = typeof evt.timestamp === "number" ? new Date(evt.timestamp) : null;
    if (!at || Number.isNaN(at.getTime())) return skip("no_timestamp");
    const contact = await this.prisma.contact.findFirst({
      where: { workspaceId, externalSource: channel, externalId: senderId },
      select: { id: true },
    });
    if (!contact) return skip("unknown_contact");
    // The same key appendInboundMessage files this customer's messages under.
    const conv = await this.prisma.conversation.findFirst({
      where: { workspaceId, contactId: contact.id, channel },
      select: { id: true, channelId: true },
    });
    if (!conv) return skip("unknown_conversation");
    const touch = await this.adReferrals.captureMeta(referral, {
      workspaceId,
      channelId: conv.channelId ?? null,
      conversationId: conv.id,
      contactId: contact.id,
      messageId: null,
      eventKey: `meta:${channel}:${accountId}:${senderId}:${at.getTime()}`,
      at,
    });
    if (touch?.firstTouch) {
      this.realtime.emitToWorkspace(workspaceId, "inbox.activity", { channel, conversationId: conv.id });
    }
  }

  /** Stores an inbound message; null for a redelivery (nothing stored). */
  private async appendInboundMessage(input: {
    workspaceId: string;
    contactId: string;
    channel: string;
    body: string;
    timestamp?: number;
    mid?: string;
  }): Promise<StoredMessage | null> {
    // Idempotency: Meta redelivers webhooks on any non-200/timeout, so the same
    // `mid` can arrive repeatedly. Skip if we've already stored it — otherwise
    // the unread counter double-counts and the thread shows duplicates.
    if (input.mid) {
      const seen = await this.prisma.message.findFirst({
        where: { workspaceId: input.workspaceId, metaMessageId: input.mid },
        select: { id: true },
      });
      if (seen) return null;
    }

    let conv = await this.prisma.conversation.findFirst({
      where: {
        workspaceId: input.workspaceId,
        contactId: input.contactId,
        channel: input.channel,
      },
    });
    if (!conv) {
      conv = await this.prisma.conversation.create({
        data: {
          aiEnabled: await aiOnForNewConversation(this.prisma, input.workspaceId),
          workspaceId: input.workspaceId,
          contactId: input.contactId,
          unread: 1,
          pinned: false,
          lastAt: "now",
          lastFrom: "them",
          preview: input.body.slice(0, 140),
          channel: input.channel,
          status: "human",
          intent: "—",
          confidence: 0,
        },
      });
    } else {
      await this.prisma.conversation.update({
        where: { id: conv.id },
        data: {
          preview: input.body.slice(0, 140),
          lastAt: "now",
          lastFrom: "them",
          unread: { increment: 1 },
        },
      });
    }
    const ts = input.timestamp ? new Date(input.timestamp) : new Date();
    const d = isNaN(ts.getTime()) ? new Date() : ts;
    const t = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    const message = await this.prisma.message.create({
      data: {
        workspaceId: input.workspaceId,
        conversationId: conv.id,
        from: "them",
        body: input.body,
        t,
        createdAt: d,
        metaMessageId: input.mid ?? null,
      },
    });
    return { conversationId: conv.id, channelId: conv.channelId ?? null, messageId: message.id, at: d };
  }
}

/** What `appendInboundMessage` stored, for the referral that rode the message. */
interface StoredMessage {
  conversationId: string;
  channelId: string | null;
  messageId: string;
  at: Date;
}
