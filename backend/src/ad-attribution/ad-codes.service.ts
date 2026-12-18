import { Injectable, Optional } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import type { Viewer } from "../permissions/visibility";
import { codeMatcher, parseCodes } from "./ad-codes";
import { AdFunnelService, type FunnelGroup, type FunnelPipeline, type FunnelUnavailable } from "./ad-funnel.service";
import { resolveDayRange } from "./ad-range";
import { attributionTimeZone } from "./ad-sources.service";

/** Code-bearing customer messages read per report; more sets `truncated`. */
export const CODE_HITS_MAX = 5_000;

export interface AdCodeRow {
  code: string;
  /** Conversations whose first customer message carried the code, in the range. */
  conversations: number;
  /** Of those, the ones that also have an ad referral (first touch). */
  fromAds: number;
  /** `Conversation.channel` → count. */
  byChannel: Record<string, number>;
  /** Customers of those conversations with a ticket in the pipeline (0 without one). */
  leads: number;
  /** Stage id → customers whose ticket reached it (empty without a pipeline). */
  reached: Record<string, number>;
}

/** `GET /ad-sources/codes`. */
export interface AdCodesReport {
  range: { from: string; to: string; tz: string };
  /** One row per requested code, in the order asked, zeros included. */
  codes: AdCodeRow[];
  /** More than CODE_HITS_MAX messages matched: the counts are a lower bound. */
  truncated: boolean;
  /** The pipeline `leads` and `reached` are read against (AdFunnelService). */
  pipeline: FunnelPipeline | null;
  unavailable: FunnelUnavailable | null;
}

/**
 * Conversations per message code, and how far their customers got in the
 * sales pipeline (aggregate counts only, so no conversation scope: the same
 * rule as the Ads overview; the pipeline figures need `tickets.view`).
 *
 * First touch, as for ad referrals: a conversation counts for a code only
 * when its **first** customer message carries it, and it counts on that
 * message's day. A returning customer who sends a code later is not counted.
 * A message with two codes counts for the one that comes first in the text.
 *
 * Nothing is stored: the report reads `Message`, so it also covers
 * conversations from before it existed.
 */
@Injectable()
export class AdCodesService {
  private readonly funnel: AdFunnelService;

  constructor(
    private readonly prisma: PrismaService,
    // Unit specs may build the service alone; the app injects the shared one.
    @Optional() funnel?: AdFunnelService,
  ) {
    this.funnel = funnel ?? new AdFunnelService(prisma);
  }

  async report(
    workspaceId: string,
    q: { from?: string; to?: string; codes?: string } = {},
    viewer?: Viewer,
    now: Date = new Date(),
  ): Promise<AdCodesReport> {
    const codes = parseCodes(q.codes);
    const range = resolveDayRange(q, await attributionTimeZone(this.prisma, workspaceId), now);
    const rows = new Map<string, AdCodeRow>(
      codes.map((c) => [c, { code: c, conversations: 0, fromAds: 0, byChannel: {}, leads: 0, reached: {} }]),
    );
    const { pipeline, unavailable } = codes.length
      ? await this.funnel.pipelineFor(workspaceId, viewer)
      : { pipeline: null, unavailable: null };
    const result = (truncated: boolean): AdCodesReport => ({
      range: { from: range.from, to: range.to, tz: range.tz },
      codes: [...rows.values()],
      truncated,
      pipeline,
      unavailable,
    });
    if (codes.length === 0) return result(false);
    if (pipeline) for (const row of rows.values()) row.reached = Object.fromEntries(pipeline.stages.map((s) => [s.id, 0]));

    // 1. Customer messages in the range that contain a code as a substring
    //    (ILIKE); `codeMatcher` then keeps whole-token matches only.
    const hits = await this.prisma.message.findMany({
      where: {
        workspaceId,
        from: "them",
        createdAt: { gte: range.start, lt: range.end },
        OR: codes.map((c) => ({ body: { contains: c, mode: "insensitive" as const } })),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: CODE_HITS_MAX + 1,
      select: { conversationId: true, body: true, createdAt: true },
    });
    const truncated = hits.length > CODE_HITS_MAX;
    const match = codeMatcher(codes);
    /** conversationId → its earliest code-bearing customer message in the range. */
    const candidate = new Map<string, { code: string; at: number }>();
    for (const h of hits.slice(0, CODE_HITS_MAX)) {
      if (candidate.has(h.conversationId)) continue;
      const code = match(h.body);
      if (code) candidate.set(h.conversationId, { code, at: h.createdAt.getTime() });
    }
    if (candidate.size === 0) return result(truncated);

    // 2. Keep the conversations where that message is the first customer
    //    message ever (an earlier one, in or before the range, rules it out).
    const firsts = await this.prisma.message.groupBy({
      by: ["conversationId"],
      where: { workspaceId, conversationId: { in: [...candidate.keys()] }, from: "them" },
      _min: { createdAt: true },
    });
    const won = new Map<string, { code: string; at: number }>();
    for (const f of firsts) {
      const c = candidate.get(f.conversationId);
      const first = f._min.createdAt;
      if (c && first && first.getTime() === c.at) won.set(f.conversationId, c);
    }
    if (won.size === 0) return result(truncated);

    // 3. Channel and ad referral of each counted conversation.
    const convs = await this.prisma.conversation.findMany({
      where: { workspaceId, id: { in: [...won.keys()] } },
      select: { id: true, channel: true, adSourceId: true, contactId: true },
    });
    /** code → its customers, each with the time of their code-bearing first message. */
    const groups = new Map<string, FunnelGroup>(codes.map((c) => [c, new Map()]));
    for (const c of convs) {
      const hit = won.get(c.id)!;
      const row = rows.get(hit.code);
      if (!row) continue;
      row.conversations++;
      if (c.adSourceId) row.fromAds++;
      row.byChannel[c.channel] = (row.byChannel[c.channel] ?? 0) + 1;
      const group = groups.get(hit.code)!;
      const seen = group.get(c.contactId);
      if (!seen || seen.getTime() > hit.at) group.set(c.contactId, new Date(hit.at));
    }

    // 4. How far those customers got in the pipeline.
    if (pipeline) {
      const counts = await this.funnel.counts(workspaceId, pipeline, groups);
      for (const row of rows.values()) {
        const c = counts.get(row.code);
        if (c) Object.assign(row, { leads: c.leads, reached: c.reached });
      }
    }
    return result(truncated);
  }
}
