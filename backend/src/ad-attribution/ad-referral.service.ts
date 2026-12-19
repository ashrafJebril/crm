import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { AdSource } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { MediaService } from "../media/media.service";
import { ConversationEventsService } from "../conversation-events/conversation-events.service";
import { emitTrigger } from "../parity/parity-triggers";
import {
  parseDmReferral,
  parseMetaReferral,
  parseZernioDmReferral,
  parseZernioReferral,
  type NormalizedReferral,
  type ReferralDropKey,
} from "./referral";
import { makeFetchCreative, rehostCreative, type FetchCreative, type RehostResult } from "./creative-rehost";

/** DI token for the creative fetcher (specs and Task 4 inject a stub). */
export const CREATIVE_FETCH = "SP15_CREATIVE_FETCH";

export type ReferralProvider = "zernio" | "meta";

export interface CaptureInput {
  workspaceId: string;
  channelId: string | null;
  conversationId: string;
  contactId: string;
  /** Our Message.id of the inbound message that carried the referral. */
  messageId: string;
  provider: ReferralProvider;
  referral: NormalizedReferral;
  /** The message time. */
  at: Date;
}

export interface CaptureResult {
  adSourceId: string;
  /** True when this touch set the conversation's first ad. */
  firstTouch: boolean;
}

export type CaptureContext = Omit<CaptureInput, "referral" | "provider">;

export interface SyncAdInput {
  sourceId: string;
  adAccountId: string | null;
  adName: string | null;
  adSetName: string | null;
  campaignName: string | null;
}

/** Creative fields filled from referrals, never overwritten with null. */
const CREATIVE = ["headline", "body", "mediaType", "sourceUrl", "welcomeText"] as const;
const SOURCE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

type Db = Pick<PrismaService, "adSource">;

/** The channels whose inbound messages can carry an ad referral. */
const REFERRAL_CHANNELS = new Set(["whatsapp", "facebook", "instagram"]);
export const isReferralChannel = (channel: string): boolean => REFERRAL_CHANNELS.has(channel);

const isUnique = (e: unknown) => (e as { code?: string })?.code === "P2002";

/** Find-or-create by `(workspaceId, sourceType, sourceId)`, race-safe (P2002 → re-read). */
async function findOrCreate(
  prisma: Db,
  key: { workspaceId: string; sourceType: string; sourceId: string },
  create: () => Record<string, unknown>,
): Promise<{ row: AdSource; created: boolean }> {
  const where = { workspaceId_sourceType_sourceId: key };
  const found = await prisma.adSource.findUnique({ where });
  if (found) return { row: found, created: false };
  try {
    const row = await prisma.adSource.create({ data: { ...key, ...create() } as never });
    return { row, created: true };
  } catch (e) {
    if (!isUnique(e)) throw e;
    const row = await prisma.adSource.findUnique({ where });
    if (!row) throw e;
    return { row, created: false };
  }
}

/**
 * Task 2's spend sync: the `AdSource` row for an insights `ad_id`. The sync
 * is the ad account's own read, so its names win (`namesFrom: "meta_sync"`)
 * and it sets `adAccountId`. Creative fields are never touched. A null name
 * never erases a known one. Returns null for an unusable ad id.
 */
export async function upsertAdSourceFromSync(
  prisma: Db,
  workspaceId: string,
  input: SyncAdInput,
): Promise<{ id: string } | null> {
  if (!SOURCE_ID.test(input.sourceId ?? "")) return null;
  const names = {
    ...(input.adName ? { adName: input.adName } : {}),
    ...(input.adSetName ? { adSetName: input.adSetName } : {}),
    ...(input.campaignName ? { campaignName: input.campaignName } : {}),
  };
  const hasNames = Object.keys(names).length > 0;
  const fields = {
    ...names,
    ...(hasNames ? { namesFrom: "meta_sync" } : {}),
    ...(input.adAccountId ? { adAccountId: input.adAccountId } : {}),
  };
  const { row, created } = await findOrCreate(
    prisma,
    { workspaceId, sourceType: "ad", sourceId: input.sourceId },
    () => fields,
  );
  if (!created && Object.entries(fields).some(([k, v]) => (row as Record<string, unknown>)[k] !== v)) {
    await prisma.adSource.update({ where: { id: row.id }, data: fields });
  }
  return { id: row.id };
}

/**
 * SP-15: stores click-to-WhatsApp referrals (Architecture → Capture), and
 * click-to-Messenger / click-to-Instagram-Direct referrals the same way.
 * `capture` runs after the inbound Message row exists and never throws: a
 * failure is logged as a key (no payload, no PII) and the webhook carries on.
 */
@Injectable()
export class AdReferralService {
  private readonly log = new Logger(AdReferralService.name);
  private readonly fetchCreative: FetchCreative;
  /** Re-hosts started by this instance and not yet finished (specs await them). */
  private readonly pending = new Set<Promise<RehostResult>>();

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly media?: MediaService,
    @Optional() @Inject(CREATIVE_FETCH) fetchCreative?: FetchCreative,
    @Optional() private readonly timeline?: ConversationEventsService,
    @Optional() private readonly emitter?: EventEmitter2,
  ) {
    this.fetchCreative = fetchCreative ?? makeFetchCreative();
  }

  /**
   * Zernio `message.received` / `conversation.started` (inbound only). The
   * channel picks the referral shape: CTWA on WhatsApp, the DM shape on
   * Messenger / Instagram; any other channel captures nothing. Never throws.
   */
  async captureZernio(evt: unknown, ctx: CaptureContext, channel = "whatsapp"): Promise<CaptureResult | null> {
    if (!isReferralChannel(channel)) return null;
    let referral: NormalizedReferral | null = null;
    try {
      const onDrop = (k: ReferralDropKey) => this.dropped(k, "zernio");
      referral = channel === "whatsapp" ? parseZernioReferral(evt, onDrop) : parseZernioDmReferral(evt, onDrop);
    } catch {
      this.log.warn("referral_parse_failed provider=zernio");
    }
    return referral ? this.capture({ ...ctx, provider: "zernio", referral }) : null;
  }

  /** Meta-direct `messages[].referral`. Never throws. */
  async captureMeta(raw: unknown, ctx: CaptureContext): Promise<CaptureResult | null> {
    if (raw === undefined || raw === null) return null;
    let referral: NormalizedReferral | null = null;
    try {
      referral = parseMetaReferral(raw, (k) => this.dropped(k, "meta"));
    } catch {
      this.log.warn("referral_parse_failed provider=meta");
    }
    return referral ? this.capture({ ...ctx, provider: "meta", referral }) : null;
  }

  /** Meta-direct Messenger / Instagram `messaging[].message.referral`. Never throws. */
  async captureMetaDm(raw: unknown, ctx: CaptureContext): Promise<CaptureResult | null> {
    if (raw === undefined || raw === null) return null;
    let referral: NormalizedReferral | null = null;
    try {
      referral = parseDmReferral(raw, (k) => this.dropped(k, "meta"));
    } catch {
      this.log.warn("referral_parse_failed provider=meta");
    }
    return referral ? this.capture({ ...ctx, provider: "meta", referral }) : null;
  }

  private dropped(key: ReferralDropKey, provider: ReferralProvider) {
    this.log.warn(`${key} provider=${provider}`);
  }

  /**
   * 1. skip a repeated click (review I1): a touch already stored for this
   *    conversation and ad with the same `ctwaClid`, or, for a Zernio touch
   *    without a click id, any touch for this conversation and ad;
   * 2. upsert the workspace's AdSource (fill-only for creative fields);
   * 3. in ONE transaction (review M1): insert the touch (`messageId` unique:
   *    a redelivery is a no-op and returns null) and set the conversation's
   *    first touch only while `adSourceId` is null (one guarded update, so
   *    only one referral wins, also under a race);
   * 4. move first/lastReferredAt with guarded updates, never backwards (M2);
   * 5. queue the creative re-host without awaiting it.
   */
  async capture(input: CaptureInput): Promise<CaptureResult | null> {
    try {
      return await this.doCapture(input);
    } catch (e) {
      const code = (e as { code?: string })?.code ?? (e as Error)?.name ?? "error";
      this.log.warn(`referral_capture_failed provider=${input.provider} code=${String(code).slice(0, 40)}`);
      return null;
    }
  }

  /** Review I1: the same click already produced a touch in this conversation. */
  private async isRepeat(db: Pick<PrismaService, "adReferral">, input: CaptureInput, adSourceId: string): Promise<boolean> {
    const clid = input.referral.ctwaClid;
    if (!clid && input.provider !== "zernio") return false;
    const hit = await db.adReferral.findFirst({
      where: {
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
        adSourceId,
        ...(clid ? { ctwaClid: clid } : {}),
      },
      select: { id: true },
    });
    return !!hit;
  }

  private async doCapture(input: CaptureInput): Promise<CaptureResult | null> {
    const { workspaceId, referral: ref, at } = input;
    const seen = await this.prisma.adReferral.findUnique({ where: { messageId: input.messageId }, select: { id: true } });
    if (seen) return null;

    const key = { workspaceId, sourceType: ref.sourceType, sourceId: ref.sourceId };
    const known = await this.prisma.adSource.findUnique({
      where: { workspaceId_sourceType_sourceId: key },
      select: { id: true },
    });
    // A repeated click changes nothing at all (no creative fill, no dates).
    if (known && (await this.isRepeat(this.prisma, input, known.id))) return null;

    const { row: src, created } = await this.upsertFromReferral(workspaceId, ref, at);

    const firstTouch = await this.prisma.$transaction(async (tx) => {
      if (await this.isRepeat(tx, input, src.id)) return null;
      const inserted = await tx.adReferral.createMany({
        data: [
          {
            workspaceId,
            adSourceId: src.id,
            conversationId: input.conversationId,
            contactId: input.contactId,
            channelId: input.channelId,
            messageId: input.messageId,
            provider: input.provider,
            ctwaClid: ref.ctwaClid,
            firstTouch: false,
            referredAt: at,
          },
        ],
        skipDuplicates: true,
      });
      if (inserted.count === 0) return null;
      const won = await tx.conversation.updateMany({
        where: { id: input.conversationId, workspaceId, adSourceId: null },
        data: { adSourceId: src.id, adReferredAt: at },
      });
      if (won.count !== 1) return false;
      await tx.adReferral.updateMany({ where: { messageId: input.messageId, workspaceId }, data: { firstTouch: true } });
      return true;
    });
    if (firstTouch === null) return null;

    if (!created) await this.moveReferralDates(workspaceId, src.id, at);
    if (!src.mediaId && src.mediaUrl) this.queueRehost(src);
    await this.afterCapture(input, src);
    return { adSourceId: src.id, firstTouch };
  }

  /**
   * respond.io parity, after a stored touch: the contact's first touch (only
   * while unset) and last touch (never moved backwards), the `ad_referral`
   * timeline event and the `click_to_chat_ad` workflow trigger. Never throws.
   */
  private async afterCapture(input: CaptureInput, src: AdSource): Promise<void> {
    try {
      const { workspaceId, contactId, conversationId, at } = input;
      const ref = await this.prisma.adReferral.findUnique({
        where: { messageId: input.messageId },
        select: { id: true, ctwaClid: true, referredAt: true },
      });
      if (!ref) return;
      await this.prisma.contact.updateMany({
        where: { id: contactId, workspaceId, firstAdReferralId: null },
        data: { firstAdReferralId: ref.id },
      });
      const contact = await this.prisma.contact.findFirst({
        where: { id: contactId, workspaceId },
        select: { id: true, name: true, phone: true, email: true, lifecycle: true, lastAdReferralId: true },
      });
      if (!contact) return;
      const prev =
        contact.lastAdReferralId && contact.lastAdReferralId !== ref.id
          ? await this.prisma.adReferral.findFirst({
              where: { id: contact.lastAdReferralId, workspaceId },
              select: { referredAt: true },
            })
          : null;
      if (!prev || prev.referredAt.getTime() <= at.getTime()) {
        await this.prisma.contact.updateMany({ where: { id: contactId, workspaceId }, data: { lastAdReferralId: ref.id } });
      }
      const conv = await this.prisma.conversation.findFirst({
        where: { id: conversationId, workspaceId },
        select: { id: true, channel: true, channelId: true },
      });
      const msg = await this.prisma.message.findFirst({ where: { id: input.messageId }, select: { body: true } });
      const ad = {
        id: src.sourceId,
        adSourceId: src.id,
        name: src.adName ?? null,
        adsetName: src.adSetName ?? null,
        campaignName: src.campaignName ?? null,
        headline: src.headline ?? input.referral.headline ?? null,
        sourceUrl: src.sourceUrl ?? input.referral.sourceUrl ?? null,
        ctwaClid: ref.ctwaClid ?? null,
        channel: conv?.channel ?? null,
        firstMessage: msg?.body ? msg.body.slice(0, 1000) : null,
        referredAt: ref.referredAt.toISOString(),
      };
      await this.timeline?.record({
        workspaceId,
        conversationId,
        contactId,
        type: "ad_referral",
        actor: { type: "contact", id: contactId },
        data: {
          adId: ad.id,
          adSourceId: src.id,
          adReferralId: ref.id,
          adName: ad.name,
          adsetName: ad.adsetName,
          campaignName: ad.campaignName,
          headline: ad.headline,
        },
      });
      emitTrigger(this.emitter, workspaceId, "click_to_chat_ad", {
        contact: { id: contact.id, name: contact.name, phone: contact.phone, email: contact.email, lifecycle: contact.lifecycle },
        conversation: conv ? { id: conv.id, channel: conv.channel, channelId: conv.channelId } : { id: conversationId },
        ad,
      });
    } catch (e) {
      const code = (e as { code?: string })?.code ?? (e as Error)?.name ?? "error";
      this.log.warn(`referral_after_capture_failed code=${String(code).slice(0, 40)}`);
    }
  }

  /**
   * Public entry for other ingestion paths (workstream C: e.g. a Messenger
   * standalone `messaging[].referral`, once the caller has stored a message
   * row for it): capture a referral for an already stored inbound message.
   * `shape` picks the parser — "whatsapp" (Meta `messages[].referral`), "dm"
   * (Messenger / Instagram `referral`) or "normalized" (already a
   * NormalizedReferral). The conversation, contact and channel come from the
   * message. Never throws; null when nothing was captured.
   */
  async captureForMessage(input: {
    workspaceId: string;
    messageId: string;
    raw: unknown;
    shape: "whatsapp" | "dm" | "normalized";
    provider?: ReferralProvider;
    at?: Date;
  }): Promise<CaptureResult | null> {
    try {
      const msg = await this.prisma.message.findFirst({
        where: { id: input.messageId, workspaceId: input.workspaceId },
        select: { id: true, conversationId: true, createdAt: true },
      });
      if (!msg) return null;
      const conv = await this.prisma.conversation.findFirst({
        where: { id: msg.conversationId, workspaceId: input.workspaceId },
        select: { id: true, contactId: true, channelId: true },
      });
      if (!conv) return null;
      const ctx: CaptureContext = {
        workspaceId: input.workspaceId,
        channelId: conv.channelId ?? null,
        conversationId: conv.id,
        contactId: conv.contactId,
        messageId: msg.id,
        at: input.at ?? msg.createdAt ?? new Date(),
      };
      if (input.shape === "whatsapp") return await this.captureMeta(input.raw, ctx);
      if (input.shape === "dm") return await this.captureMetaDm(input.raw, ctx);
      const referral = input.raw as NormalizedReferral | null;
      if (!referral?.sourceId || !referral.sourceType) return null;
      return await this.capture({ ...ctx, provider: input.provider ?? "meta", referral });
    } catch {
      this.log.warn("referral_capture_for_message_failed");
      return null;
    }
  }

  /** Review M2: guarded writes, so concurrent touches never move a date backwards. */
  private async moveReferralDates(workspaceId: string, id: string, at: Date): Promise<void> {
    await this.prisma.adSource.updateMany({
      where: { id, workspaceId, OR: [{ lastReferredAt: null }, { lastReferredAt: { lt: at } }] },
      data: { lastReferredAt: at },
    });
    await this.prisma.adSource.updateMany({
      where: { id, workspaceId, OR: [{ firstReferredAt: null }, { firstReferredAt: { gt: at } }] },
      data: { firstReferredAt: at },
    });
  }

  private async upsertFromReferral(
    workspaceId: string,
    ref: NormalizedReferral,
    at: Date,
  ): Promise<{ row: AdSource; created: boolean }> {
    const names = ref.names;
    const { row, created } = await findOrCreate(
      this.prisma,
      { workspaceId, sourceType: ref.sourceType, sourceId: ref.sourceId },
      () => ({
        headline: ref.headline,
        body: ref.body,
        mediaType: ref.mediaType,
        mediaUrl: ref.mediaUrl,
        sourceUrl: ref.sourceUrl,
        welcomeText: ref.welcomeText,
        adName: names?.adName ?? null,
        adSetName: names?.adSetName ?? null,
        campaignName: names?.campaignName ?? null,
        adAccountId: names?.adAccountId ?? null,
        namesFrom: names && (names.adName || names.adSetName || names.campaignName) ? "zernio" : null,
        firstReferredAt: at,
        lastReferredAt: at,
      }),
    );
    if (created) return { row, created };

    const patch: Record<string, unknown> = {};
    for (const f of CREATIVE) if (row[f] == null && ref[f] != null) patch[f] = ref[f];
    // A fresh signed link replaces an older one while nothing is re-hosted,
    // so the retry on this referral fetches a link that still loads.
    if (!row.mediaId && ref.mediaUrl && ref.mediaUrl !== row.mediaUrl) patch.mediaUrl = ref.mediaUrl;
    // Zernio's synced names; the Meta spend sync's names always win (ruling 3).
    if (names && row.namesFrom !== "meta_sync") {
      let named = false;
      for (const f of ["adName", "adSetName", "campaignName"] as const) {
        if (names[f] && names[f] !== row[f]) patch[f] = names[f];
        if (names[f]) named = true;
      }
      if (named && row.namesFrom !== "zernio") patch.namesFrom = "zernio";
    }
    if (names?.adAccountId && !row.adAccountId) patch.adAccountId = names.adAccountId;
    // first/lastReferredAt move only after the touch is stored (moveReferralDates).
    if (Object.keys(patch).length === 0) return { row, created };
    return { row: await this.prisma.adSource.update({ where: { id: row.id }, data: patch }), created };
  }

  /** Task 2: see `upsertAdSourceFromSync`. */
  upsertFromSync(workspaceId: string, input: SyncAdInput): Promise<{ id: string } | null> {
    return upsertAdSourceFromSync(this.prisma, workspaceId, input);
  }

  private queueRehost(src: AdSource) {
    if (!this.media) return;
    const p = rehostCreative(src, { prisma: this.prisma, media: this.media, fetchCreative: this.fetchCreative, log: this.log });
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
  }

  /** Specs: wait for every queued re-host to settle. */
  async drain(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }
}
