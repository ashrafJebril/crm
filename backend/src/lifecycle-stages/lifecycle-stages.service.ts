import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { PrismaService } from "../prisma/prisma.service";
import {
  ConversationEventsService,
  type EventActor,
  type EventActorType,
} from "../conversation-events/conversation-events.service";
import type { LifecycleServiceContract } from "../parity/parity-contracts";
import { emitTrigger } from "../parity/parity-triggers";
import { loadTriggerContact } from "../contacts/trigger-contact";
import { isValidKey, latinKey, uniqueKey } from "./latin-key";

/** Who changed a lifecycle. `import` exists only in the history (never on the timeline). */
export type LifecycleActorType = EventActorType | "import";
export interface LifecycleActor {
  type: LifecycleActorType;
  id?: string | null;
}

export const STAGE_KINDS = ["active", "lost"] as const;
export type StageKind = (typeof STAGE_KINDS)[number];

export interface StageRow {
  id: string;
  workspaceId: string;
  key: string;
  name: string;
  emoji: string | null;
  description: string | null;
  position: number;
  kind: string;
  isDefault: boolean;
  isWon: boolean;
  archivedAt: Date | null;
}

export interface CreateStageInput {
  name: string;
  key?: string;
  emoji?: string | null;
  description?: string | null;
  kind?: StageKind;
}

export interface UpdateStageInput {
  name?: string;
  emoji?: string | null;
  description?: string | null;
  kind?: StageKind;
  isDefault?: boolean;
  isWon?: boolean;
  /** false restores an archived stage. */
  archived?: boolean;
}

export interface SetLifecycleOptions {
  conversationId?: string | null;
  /** false: write history but never fire the `lifecycle_updated` workflow trigger (imports). */
  emitTrigger?: boolean;
  /** false: skip the conversation timeline event. */
  recordEvent?: boolean;
  /**
   * Integration sync (HJZ, Tiremall): an unknown key creates the stage
   * instead of failing, so an external system's value is never dropped.
   */
  createMissing?: boolean;
}

/** Stage order everywhere: active stages first, then lost, each by position. */
export function sortStages<T extends { kind: string; position: number }>(rows: T[]): T[] {
  const rank = (k: string) => (k === "lost" ? 1 : 0);
  return [...rows].sort((a, b) => rank(a.kind) - rank(b.kind) || a.position - b.position);
}

/**
 * Match a raw value to a stage key: exact key, then key case-insensitively
 * (legacy "Lead" → lead), then the stage name case-insensitively ("Hot Lead").
 */
export function matchStageKey(stages: Array<{ key: string; name: string }>, raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  const exact = stages.find((s) => s.key === v);
  if (exact) return exact.key;
  const lc = v.toLowerCase();
  const byKey = stages.find((s) => s.key.toLowerCase() === lc);
  if (byKey) return byKey.key;
  const byName = stages.find((s) => s.name.trim().toLowerCase() === lc);
  return byName ? byName.key : null;
}

function cleanText(v: string | null | undefined, max: number, field: string): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "string") throw new BadRequestException(`${field} must be a string`);
  const t = v.trim();
  if (t.length > max) throw new BadRequestException(`${field} is too long (max ${max})`);
  return t || null;
}

function eventActor(actor: LifecycleActor): EventActor {
  return { type: actor.type === "import" ? "system" : actor.type, id: actor.id ?? null };
}

/**
 * respond.io parity (§6, §7): configurable lifecycle stages, every lifecycle
 * change with its history row + timeline event + workflow trigger, and
 * contact blocking.
 */
@Injectable()
export class LifecycleStagesService implements LifecycleServiceContract {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly convEvents?: ConversationEventsService,
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  // ── Stages ──────────────────────────────────────────────────────────────

  private async rows(workspaceId: string, includeArchived: boolean): Promise<StageRow[]> {
    const rows = (await this.prisma.lifecycleStage.findMany({
      where: { workspaceId, ...(includeArchived ? {} : { archivedAt: null }) },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    })) as StageRow[];
    return sortStages(rows ?? []);
  }

  /** Settings list: every stage (archived last when included). */
  async list(workspaceId: string, opts: { includeArchived?: boolean } = {}) {
    const rows = await this.rows(workspaceId, !!opts.includeArchived);
    const live = rows.filter((r) => !r.archivedAt);
    const archived = rows.filter((r) => r.archivedAt);
    return [...live, ...archived].map(shapeStage);
  }

  async listStages(workspaceId: string) {
    return (await this.rows(workspaceId, false)).map((s) => ({
      id: s.id,
      key: s.key,
      name: s.name,
      kind: s.kind,
      isDefault: s.isDefault,
      isWon: s.isWon,
      description: s.description,
      emoji: s.emoji,
      position: s.position,
    }));
  }

  /** The workspace's default (new contact) stage key, or null. */
  async defaultStageKey(workspaceId: string): Promise<string | null> {
    const row = await this.prisma.lifecycleStage.findFirst({
      where: { workspaceId, archivedAt: null, isDefault: true },
      select: { key: true },
    });
    return row?.key ?? null;
  }

  /**
   * Canonical stage key for a raw value (key, legacy capitalised key or stage
   * name); null/"" → null. Throws 400 on an unknown or archived stage.
   */
  async resolveStageKey(workspaceId: string, raw: string | null | undefined): Promise<string | null> {
    if (raw === null || raw === undefined || !String(raw).trim()) return null;
    const stages = await this.rows(workspaceId, false);
    const key = matchStageKey(stages, String(raw));
    if (!key) throw new BadRequestException({ message: `Unknown lifecycle stage: ${raw}`, code: "lifecycle.unknown_stage" });
    return key;
  }

  /** Resolve many raw values at once (imports); unknown values map to null. */
  async resolveMany(workspaceId: string, raws: string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    const distinct = [...new Set(raws.filter((r) => typeof r === "string"))];
    if (!distinct.length) return out;
    const stages = await this.rows(workspaceId, false);
    for (const r of distinct) out.set(r, matchStageKey(stages, r));
    return out;
  }

  async create(workspaceId: string, input: CreateStageInput) {
    const name = cleanText(input.name, 60, "name");
    if (!name) throw new BadRequestException("name is required");
    const kind: StageKind = input.kind ?? "active";
    if (!STAGE_KINDS.includes(kind)) throw new BadRequestException("kind must be active or lost");
    const all = await this.rows(workspaceId, true);
    const taken = new Set(all.map((s) => s.key));
    let key: string;
    if (input.key !== undefined && input.key !== null && input.key !== "") {
      if (!isValidKey(input.key)) {
        throw new BadRequestException("key must be lowercase latin letters, digits or _ (start with a letter, max 40)");
      }
      if (taken.has(input.key)) throw new ConflictException({ message: "A stage with this key exists", code: "lifecycle.key_taken" });
      key = input.key;
    } else {
      key = uniqueKey(latinKey(name, "stage") || `stage_${all.length + 1}`, taken);
    }
    if (all.some((s) => !s.archivedAt && s.name.trim().toLowerCase() === name.toLowerCase())) {
      throw new ConflictException({ message: "A stage with this name exists", code: "lifecycle.name_taken" });
    }
    const hasDefault = all.some((s) => !s.archivedAt && s.isDefault);
    const position = all.reduce((m, s) => Math.max(m, s.position), -1) + 1;
    const row = (await this.prisma.lifecycleStage.create({
      data: {
        workspaceId,
        key,
        name,
        emoji: cleanText(input.emoji, 16, "emoji") ?? null,
        description: cleanText(input.description, 500, "description") ?? null,
        kind,
        position,
        // The first active stage becomes the default (exactly one active default).
        isDefault: !hasDefault && kind === "active",
        isWon: false,
      },
    })) as StageRow;
    return shapeStage(row);
  }

  private async getRow(workspaceId: string, id: string): Promise<StageRow> {
    const row = (await this.prisma.lifecycleStage.findFirst({ where: { id, workspaceId } })) as StageRow | null;
    if (!row) throw new NotFoundException("Lifecycle stage not found");
    return row;
  }

  async update(workspaceId: string, id: string, input: UpdateStageInput) {
    const row = await this.getRow(workspaceId, id);
    const data: Record<string, unknown> = {};
    if (input.name !== undefined) {
      const name = cleanText(input.name, 60, "name");
      if (!name) throw new BadRequestException("name is required");
      const clash = await this.prisma.lifecycleStage.findFirst({
        where: { workspaceId, archivedAt: null, id: { not: id }, name: { equals: name, mode: "insensitive" } },
        select: { id: true },
      });
      if (clash) throw new ConflictException({ message: "A stage with this name exists", code: "lifecycle.name_taken" });
      data.name = name;
    }
    if (input.emoji !== undefined) data.emoji = cleanText(input.emoji, 16, "emoji");
    if (input.description !== undefined) data.description = cleanText(input.description, 500, "description");

    let archived = !!row.archivedAt;
    if (input.archived === false && row.archivedAt) {
      data.archivedAt = null;
      archived = false;
    } else if (input.archived === true && !row.archivedAt) {
      return this.archive(workspaceId, id);
    }

    const kind = input.kind ?? (row.kind as StageKind);
    if (input.kind !== undefined) {
      if (!STAGE_KINDS.includes(input.kind)) throw new BadRequestException("kind must be active or lost");
      data.kind = input.kind;
    }
    const willBeDefault = input.isDefault ?? row.isDefault;
    const willBeWon = input.isWon ?? row.isWon;
    if (willBeDefault && kind !== "active") {
      throw new BadRequestException({ message: "The default stage must be an active stage", code: "lifecycle.default_must_be_active" });
    }
    if (input.isWon === true && kind !== "active") {
      throw new BadRequestException({ message: "The won stage must be an active stage", code: "lifecycle.won_must_be_active" });
    }
    if (input.isDefault === true && archived) throw new BadRequestException("An archived stage cannot be the default");
    if (input.isWon === true && archived) throw new BadRequestException("An archived stage cannot be the won stage");
    if (input.isDefault === false && row.isDefault) {
      throw new BadRequestException({
        message: "There must always be one default stage — make another stage the default instead",
        code: "lifecycle.default_required",
      });
    }
    // Moving the won stage to "lost" drops the won marker.
    if (willBeWon && kind !== "active") data.isWon = false;
    else if (input.isWon !== undefined) data.isWon = input.isWon;
    if (input.isDefault !== undefined) data.isDefault = input.isDefault;

    const ops: unknown[] = [];
    if (input.isDefault === true && !row.isDefault) {
      ops.push(
        this.prisma.lifecycleStage.updateMany({
          where: { workspaceId, isDefault: true, id: { not: id } },
          data: { isDefault: false },
        }),
      );
    }
    if (input.isWon === true && !row.isWon) {
      ops.push(
        this.prisma.lifecycleStage.updateMany({
          where: { workspaceId, isWon: true, id: { not: id } },
          data: { isWon: false },
        }),
      );
    }
    ops.push(this.prisma.lifecycleStage.updateMany({ where: { id, workspaceId }, data }));
    await this.prisma.$transaction(ops as never);
    return shapeStage(await this.getRow(workspaceId, id));
  }

  /** Archive (never delete): contacts keep the key; the stage leaves pickers. */
  async archive(workspaceId: string, id: string) {
    const row = await this.getRow(workspaceId, id);
    if (row.isDefault) {
      throw new BadRequestException({
        message: "The default stage cannot be archived — make another stage the default first",
        code: "lifecycle.default_archive",
      });
    }
    if (!row.archivedAt) {
      await this.prisma.lifecycleStage.updateMany({
        where: { id, workspaceId },
        data: { archivedAt: new Date(), isWon: false },
      });
    }
    const contacts = await this.prisma.contact.count({ where: { workspaceId, lifecycle: row.key } });
    return { ...shapeStage(await this.getRow(workspaceId, id)), contacts };
  }

  /** `PUT /lifecycle-stages/order {keys}`: listed keys take positions 0..n-1. */
  async reorder(workspaceId: string, keys: unknown) {
    if (!Array.isArray(keys) || keys.some((k) => typeof k !== "string")) {
      throw new BadRequestException("keys must be an array of stage keys");
    }
    const list = keys as string[];
    if (new Set(list).size !== list.length) throw new BadRequestException("keys must be unique");
    const all = await this.rows(workspaceId, true);
    const byKey = new Map(all.map((s) => [s.key, s]));
    const unknown = list.filter((k) => !byKey.has(k));
    if (unknown.length) throw new BadRequestException(`Unknown stage keys: ${unknown.join(", ")}`);
    // Unlisted stages keep their relative order after the listed ones.
    const rest = all.filter((s) => !list.includes(s.key)).map((s) => s.key);
    const ordered = [...list, ...rest];
    await this.prisma.$transaction(
      ordered.map((key, position) =>
        this.prisma.lifecycleStage.updateMany({ where: { workspaceId, key }, data: { position } }),
      ) as never,
    );
    return this.list(workspaceId);
  }

  // ── Contact lifecycle ───────────────────────────────────────────────────

  async setContactLifecycle(
    workspaceId: string,
    contactId: string,
    toKey: string | null,
    actor: EventActor | LifecycleActor,
    opts: SetLifecycleOptions = {},
  ): Promise<{ changed: boolean; from: string | null; to: string | null }> {
    const contact = (await this.prisma.contact.findFirst({
      where: { id: contactId, workspaceId },
      select: { id: true, lifecycle: true, lastAdReferralId: true },
    })) as { id: string; lifecycle: string; lastAdReferralId: string | null } | null;
    if (!contact) throw new NotFoundException("Contact not found");

    const stages = await this.rows(workspaceId, true);
    const live = stages.filter((s) => !s.archivedAt);
    let to: string | null = null;
    if (toKey !== null && toKey !== undefined && String(toKey).trim()) {
      to = matchStageKey(live, String(toKey));
      if (!to && opts.createMissing) {
        const created = await this.createMissingStage(workspaceId, String(toKey), stages);
        if (created) {
          stages.push(created);
          to = created.key;
        }
      }
      if (!to) {
        throw new BadRequestException({ message: `Unknown lifecycle stage: ${toKey}`, code: "lifecycle.unknown_stage" });
      }
    }
    const stored = contact.lifecycle?.trim() ? contact.lifecycle : null;
    if (stored === to) return { changed: false, from: stored, to };
    // Only the casing of a legacy value differs ("Lead" → lead): normalise, no history.
    if (stored && to && stored.toLowerCase() === to.toLowerCase()) {
      await this.prisma.contact.updateMany({ where: { id: contactId, workspaceId }, data: { lifecycle: to } });
      return { changed: false, from: to, to };
    }
    const from = stored ? (matchStageKey(stages, stored) ?? stored) : null;

    const conversation = await this.pickConversation(workspaceId, contactId, opts.conversationId);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.contact.updateMany({
        where: { id: contactId, workspaceId },
        data: { lifecycle: to ?? "", lifecycleChangedAt: now },
      }),
      this.prisma.contactLifecycleHistory.create({
        data: {
          workspaceId,
          contactId,
          fromKey: from,
          toKey: to,
          actorType: actor.type,
          actorId: actor.id ?? null,
          conversationId: conversation?.id ?? null,
          adReferralId: contact.lastAdReferralId ?? null,
          createdAt: now,
        },
      }),
    ] as never);

    const nameOf = (k: string | null) => (k ? (stages.find((s) => s.key === k)?.name ?? k) : null);
    if (conversation && opts.recordEvent !== false && actor.type !== "import") {
      await this.convEvents?.record({
        workspaceId,
        conversationId: conversation.id,
        contactId,
        type: "lifecycle_changed",
        actor: eventActor(actor),
        data: { from, to, fromName: nameOf(from), toName: nameOf(to) },
      });
    }
    if (opts.emitTrigger !== false && actor.type !== "import" && this.events) {
      const tc = (await loadTriggerContact(this.prisma, workspaceId, contactId)) ?? { id: contactId };
      emitTrigger(this.events, workspaceId, "lifecycle_updated", {
        contact: { ...tc, lifecycle: to },
        from,
        to,
        conversation: conversation ? { id: conversation.id, channel: conversation.channel, channelId: conversation.channelId } : null,
      });
    }
    return { changed: true, from, to };
  }

  /** A stage for a value an integration wrote (archived ones are restored). */
  private async createMissingStage(workspaceId: string, raw: string, all: StageRow[]): Promise<StageRow | null> {
    const key = isValidKey(raw.trim().toLowerCase()) ? raw.trim().toLowerCase() : latinKey(raw, "stage");
    if (!key) return null;
    const archived = all.find((s) => s.key === key);
    if (archived) {
      await this.prisma.lifecycleStage.updateMany({ where: { id: archived.id, workspaceId }, data: { archivedAt: null } });
      return { ...archived, archivedAt: null };
    }
    const kind: StageKind = key === "churned" || key === "blocked" || key === "lost" ? "lost" : "active";
    const hasDefault = all.some((s) => !s.archivedAt && s.isDefault);
    const name = key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    try {
      return (await this.prisma.lifecycleStage.create({
        data: {
          workspaceId,
          key,
          name,
          kind,
          position: all.reduce((m, s) => Math.max(m, s.position), -1) + 1,
          isDefault: !hasDefault && kind === "active",
          isWon: false,
        },
      })) as StageRow;
    } catch {
      // Created concurrently by another sync event.
      return ((await this.prisma.lifecycleStage.findFirst({ where: { workspaceId, key } })) as StageRow | null) ?? null;
    }
  }

  /**
   * History rows for lifecycle values written in bulk (imports): no timeline
   * event and never a workflow trigger (respond.io imports start no automation).
   */
  async recordBulkChanges(
    workspaceId: string,
    entries: Array<{ contactId: string; from: string | null; to: string | null }>,
    actor: LifecycleActor,
  ): Promise<number> {
    const real = entries.filter((e) => (e.from ?? null) !== (e.to ?? null));
    if (!real.length) return 0;
    const now = new Date();
    await this.prisma.contactLifecycleHistory.createMany({
      data: real.map((e) => ({
        workspaceId,
        contactId: e.contactId,
        fromKey: e.from ?? null,
        toKey: e.to ?? null,
        actorType: actor.type,
        actorId: actor.id ?? null,
        createdAt: now,
      })),
    });
    await this.prisma.contact.updateMany({
      where: { workspaceId, id: { in: real.map((e) => e.contactId) } },
      data: { lifecycleChangedAt: now },
    });
    return real.length;
  }

  private async pickConversation(workspaceId: string, contactId: string, conversationId?: string | null) {
    const select = { id: true, channel: true, channelId: true } as const;
    if (conversationId) {
      const c = await this.prisma.conversation.findFirst({ where: { id: conversationId, workspaceId }, select });
      if (c) return c as { id: string; channel: string; channelId: string | null };
    }
    const latest = await this.prisma.conversation.findFirst({
      where: { workspaceId, contactId },
      orderBy: { updatedAt: "desc" },
      select,
    });
    return (latest as { id: string; channel: string; channelId: string | null } | null) ?? null;
  }

  async history(workspaceId: string, contactId: string, opts: { limit?: number } = {}) {
    const exists = await this.prisma.contact.findFirst({ where: { id: contactId, workspaceId }, select: { id: true } });
    if (!exists) throw new NotFoundException("Contact not found");
    const rows = (await this.prisma.contactLifecycleHistory.findMany({
      where: { workspaceId, contactId },
      orderBy: { createdAt: "desc" },
      take: Math.min(Math.max(opts.limit ?? 100, 1), 500),
    })) as Array<{
      id: string;
      fromKey: string | null;
      toKey: string | null;
      actorType: string;
      actorId: string | null;
      conversationId: string | null;
      adReferralId: string | null;
      createdAt: Date;
    }>;
    const stages = await this.rows(workspaceId, true);
    const stageOf = (k: string | null) => (k ? stages.find((s) => s.key === k) : undefined);
    const userIds = [...new Set(rows.filter((r) => r.actorType === "user" && r.actorId).map((r) => r.actorId as string))];
    const users = userIds.length
      ? ((await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })) as Array<{
          id: string;
          name: string | null;
        }>)
      : [];
    const userName = new Map(users.map((u) => [u.id, u.name]));
    return rows.map((r) => ({
      id: r.id,
      from: r.fromKey,
      to: r.toKey,
      fromName: r.fromKey ? (stageOf(r.fromKey)?.name ?? r.fromKey) : null,
      toName: r.toKey ? (stageOf(r.toKey)?.name ?? r.toKey) : null,
      fromEmoji: stageOf(r.fromKey)?.emoji ?? null,
      toEmoji: stageOf(r.toKey)?.emoji ?? null,
      actor: {
        type: r.actorType,
        id: r.actorId,
        name: r.actorType === "user" && r.actorId ? (userName.get(r.actorId) ?? null) : null,
      },
      conversationId: r.conversationId,
      adReferralId: r.adReferralId,
      at: r.createdAt.toISOString(),
    }));
  }

  // ── Blocking ────────────────────────────────────────────────────────────

  async isBlocked(workspaceId: string, contactId: string): Promise<boolean> {
    const c = (await this.prisma.contact.findFirst({
      where: { id: contactId, workspaceId },
      select: { blockedAt: true },
    })) as { blockedAt: Date | null } | null;
    return !!c?.blockedAt;
  }

  /**
   * Block a contact: inbound is hidden and starts no automation (routing
   * checks `isBlocked`), the contact's running/waiting workflow runs end
   * with endReason "blocked", and the timeline shows who blocked them.
   */
  async block(workspaceId: string, contactId: string, actor: EventActor) {
    const c = (await this.prisma.contact.findFirst({
      where: { id: contactId, workspaceId },
      select: { id: true, blockedAt: true },
    })) as { id: string; blockedAt: Date | null } | null;
    if (!c) throw new NotFoundException("Contact not found");
    if (c.blockedAt) return { blocked: true, blockedAt: c.blockedAt.toISOString(), cancelledRuns: 0, changed: false };
    const now = new Date();
    await this.prisma.contact.updateMany({
      where: { id: contactId, workspaceId },
      data: { blockedAt: now, blockedById: actor.type === "user" ? (actor.id ?? null) : null },
    });
    const runs = await this.prisma.workflowRun.updateMany({
      where: { workspaceId, contactId, status: { in: ["running", "waiting"] } },
      data: { status: "cancelled", endReason: "blocked", completedAt: now },
    });
    const conv = await this.pickConversation(workspaceId, contactId);
    if (conv) {
      await this.convEvents?.record({
        workspaceId,
        conversationId: conv.id,
        contactId,
        type: "blocked",
        actor,
        data: { cancelledRuns: runs.count },
      });
    }
    return { blocked: true, blockedAt: now.toISOString(), cancelledRuns: runs.count, changed: true };
  }

  async unblock(workspaceId: string, contactId: string, actor: EventActor) {
    const c = (await this.prisma.contact.findFirst({
      where: { id: contactId, workspaceId },
      select: { id: true, blockedAt: true },
    })) as { id: string; blockedAt: Date | null } | null;
    if (!c) throw new NotFoundException("Contact not found");
    if (!c.blockedAt) return { blocked: false, blockedAt: null, changed: false };
    await this.prisma.contact.updateMany({
      where: { id: contactId, workspaceId },
      data: { blockedAt: null, blockedById: null },
    });
    const conv = await this.pickConversation(workspaceId, contactId);
    if (conv) {
      await this.convEvents?.record({
        workspaceId,
        conversationId: conv.id,
        contactId,
        type: "unblocked",
        actor,
        data: {},
      });
    }
    return { blocked: false, blockedAt: null, changed: true };
  }
}

export function shapeStage(s: StageRow) {
  return {
    id: s.id,
    key: s.key,
    name: s.name,
    emoji: s.emoji,
    description: s.description,
    position: s.position,
    kind: s.kind,
    isDefault: s.isDefault,
    isWon: s.isWon,
    archived: !!s.archivedAt,
    archivedAt: s.archivedAt ? s.archivedAt.toISOString() : null,
  };
}
