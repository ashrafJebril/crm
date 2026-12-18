import { Injectable, Optional } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { PermissionService } from "../permissions/permission.service";
import type { Viewer } from "../permissions/visibility";
import { resolveDayRange } from "./ad-range";
import { attributionTimeZone } from "./ad-sources.service";

export const FUNNEL_ADS_MAX = 200;
/** Ids per `IN (...)` list. */
const CHUNK = 5_000;

export interface FunnelStage {
  id: string;
  key: string;
  label: string;
  labelAr: string;
  order: number;
  isWon: boolean;
  isTerminal: boolean;
}

/** The pipeline a funnel is read against, with its stages in board order. */
export interface FunnelPipeline {
  id: string;
  name: string;
  nameAr: string;
  stages: FunnelStage[];
}

/**
 * Why a funnel has no stage figures: the viewer may not see tickets, or the
 * workspace has no pipeline. Null when it has them.
 */
export type FunnelUnavailable = "forbidden" | "no_pipeline";

export interface FunnelCounts {
  /** Customers of the group with a ticket in the pipeline. */
  leads: number;
  /** Stage id → customers of the group whose ticket reached it. */
  reached: Record<string, number>;
}

/** One group of customers: contact id → when the group first saw them. */
export type FunnelGroup = Map<string, Date>;

/** One ad's row of `GET /ad-sources/funnel`. */
export interface AdFunnelRow extends FunnelCounts {
  id: string;
  sourceId: string;
  sourceType: string;
  adName: string | null;
  headline: string | null;
  /** Distinct conversations with a touch of the ad in the range (the overview's `started`). */
  conversations: number;
}

/** `GET /ad-sources/funnel`. */
export interface AdsFunnel {
  range: { from: string; to: string; tz: string };
  pipeline: FunnelPipeline | null;
  unavailable: FunnelUnavailable | null;
  /** Most conversations first; at most FUNNEL_ADS_MAX. */
  ads: AdFunnelRow[];
  totalAds: number;
}

const chunks = <T>(list: T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
};

/**
 * How far an ad's (or a message code's) customers got in the sales pipeline:
 * conversations → a ticket → each stage. The stages are the workspace's own,
 * so "Form filled → Invited → Activated" is a pipeline with those stages.
 *
 * Rules:
 *  - The pipeline is the one the sales insights use: the first non-archived
 *    `leads` pipeline, else the default one.
 *  - A customer counts once per group, whatever their number of tickets.
 *  - Only tickets that were open when the group first saw the customer, or
 *    were opened later, count: a sale closed before the ad is not the ad's.
 *  - A ticket reached a stage when it is in it now or ever moved into it
 *    (the sales insights' rule), so a later step back does not undo it.
 *  - Ticket figures need `tickets.view`, as in the sales insights; without
 *    it the conversation counts are still returned.
 */
@Injectable()
export class AdFunnelService {
  constructor(
    private readonly prisma: PrismaService,
    // Global PermissionsModule in the app; unit specs may omit it.
    @Optional() private readonly perm?: PermissionService,
  ) {}

  /** The pipeline and why it may be missing, for this viewer. */
  async pipelineFor(
    workspaceId: string,
    viewer: Viewer | undefined,
  ): Promise<{ pipeline: FunnelPipeline | null; unavailable: FunnelUnavailable | null }> {
    if (this.perm && !(await this.perm.viewerCan(workspaceId, viewer, "tickets.view"))) {
      return { pipeline: null, unavailable: "forbidden" };
    }
    const select = { id: true, name: true, nameAr: true } as const;
    const p =
      (await this.prisma.pipeline.findFirst({
        where: { workspaceId, kind: "leads", archivedAt: null },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select,
      })) ?? (await this.prisma.pipeline.findFirst({ where: { workspaceId, isDefault: true }, select }));
    if (!p) return { pipeline: null, unavailable: "no_pipeline" };
    const stages = await this.prisma.ticketStage.findMany({
      where: { workspaceId, pipelineId: p.id },
      orderBy: [{ order: "asc" }, { id: "asc" }],
      select: { id: true, key: true, label: true, labelAr: true, order: true, isWon: true, isTerminal: true },
    });
    return { pipeline: { ...p, stages }, unavailable: null };
  }

  /** Per group: its customers with a ticket, and how many reached each stage. */
  async counts<K>(workspaceId: string, pipeline: FunnelPipeline, groups: Map<K, FunnelGroup>): Promise<Map<K, FunnelCounts>> {
    const zero = (): FunnelCounts => ({ leads: 0, reached: Object.fromEntries(pipeline.stages.map((s) => [s.id, 0])) });
    const out = new Map<K, FunnelCounts>([...groups.keys()].map((k) => [k, zero()]));
    const contactIds = [...new Set([...groups.values()].flatMap((g) => [...g.keys()]))];
    if (contactIds.length === 0) return out;

    const tickets: Array<{ id: string; contactId: string; stageId: string; closedAt: Date | null }> = [];
    for (const ids of chunks(contactIds)) {
      tickets.push(
        ...(await this.prisma.ticket.findMany({
          where: { workspaceId, pipelineId: pipeline.id, contactId: { in: ids } },
          select: { id: true, contactId: true, stageId: true, closedAt: true },
        })),
      );
    }
    if (tickets.length === 0) return out;

    // Every stage a ticket reached: where it is now, and wherever it moved into.
    const stageIds = new Set(pipeline.stages.map((s) => s.id));
    const idOfKey = new Map(pipeline.stages.map((s) => [s.key, s.id]));
    const reachedBy = new Map<string, Set<string>>(tickets.map((t) => [t.id, new Set(stageIds.has(t.stageId) ? [t.stageId] : [])]));
    for (const ids of chunks(tickets.map((t) => t.id))) {
      const moves = await this.prisma.ticketActivity.findMany({
        where: { workspaceId, ticketId: { in: ids }, toStage: { not: null } },
        select: { ticketId: true, toStage: true },
      });
      for (const m of moves) {
        const stageId = m.toStage ? idOfKey.get(m.toStage) : undefined;
        if (stageId) reachedBy.get(m.ticketId)?.add(stageId);
      }
    }
    const byContact = new Map<string, typeof tickets>();
    for (const t of tickets) byContact.set(t.contactId, [...(byContact.get(t.contactId) ?? []), t]);

    for (const [key, group] of groups) {
      const counts = out.get(key)!;
      for (const [contactId, seenAt] of group) {
        const mine = (byContact.get(contactId) ?? []).filter((t) => !t.closedAt || t.closedAt.getTime() >= seenAt.getTime());
        if (mine.length === 0) continue;
        counts.leads++;
        const reached = new Set(mine.flatMap((t) => [...(reachedBy.get(t.id) ?? [])]));
        for (const stageId of reached) counts.reached[stageId]++;
      }
    }
    return out;
  }

  /** `GET /ad-sources/funnel`: one row per ad with a touch in the range. */
  async ads(
    workspaceId: string,
    q: { from?: string; to?: string } = {},
    viewer?: Viewer,
    now: Date = new Date(),
  ): Promise<AdsFunnel> {
    const range = resolveDayRange(q, await attributionTimeZone(this.prisma, workspaceId), now);
    const { pipeline, unavailable } = await this.pipelineFor(workspaceId, viewer);

    const touches = await this.prisma.adReferral.findMany({
      where: { workspaceId, referredAt: { gte: range.start, lt: range.end } },
      orderBy: [{ referredAt: "asc" }, { id: "asc" }],
      select: { adSourceId: true, conversationId: true, contactId: true, referredAt: true },
    });
    /** adSourceId → its conversations and its customers (with their first touch in the range). */
    const perAd = new Map<string, { conversations: Set<string>; group: FunnelGroup }>();
    for (const t of touches) {
      let a = perAd.get(t.adSourceId);
      if (!a) perAd.set(t.adSourceId, (a = { conversations: new Set(), group: new Map() }));
      a.conversations.add(t.conversationId);
      if (!a.group.has(t.contactId)) a.group.set(t.contactId, t.referredAt);
    }
    const top = [...perAd.entries()]
      .sort(([a, x], [b, y]) => y.conversations.size - x.conversations.size || a.localeCompare(b))
      .slice(0, FUNNEL_ADS_MAX);
    const ids = top.map(([id]) => id);
    const rows = ids.length
      ? await this.prisma.adSource.findMany({
          where: { workspaceId, id: { in: ids } },
          select: { id: true, sourceId: true, sourceType: true, adName: true, headline: true },
        })
      : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const counts = pipeline ? await this.counts(workspaceId, pipeline, new Map(top.map(([id, a]) => [id, a.group]))) : null;

    const ads: AdFunnelRow[] = [];
    for (const [id, a] of top) {
      const ad = byId.get(id);
      if (!ad) continue;
      const c = counts?.get(id) ?? { leads: 0, reached: {} };
      ads.push({
        id,
        sourceId: ad.sourceId,
        sourceType: ad.sourceType,
        adName: ad.adName ?? null,
        headline: ad.headline ?? null,
        conversations: a.conversations.size,
        leads: c.leads,
        reached: c.reached,
      });
    }
    return {
      range: { from: range.from, to: range.to, tz: range.tz },
      pipeline,
      unavailable,
      ads,
      totalAds: perAd.size,
    };
  }
}
