/**
 * Everything a brand-new workspace needs to be usable on day one.
 *
 * Before this existed, provisioning created only user + workspace + membership:
 * the client's Pipeline screen was empty, the inbound-message automation
 * silently no-opped (it resolves stages by groupKey and there were none), and
 * the Contacts → Groups tab had nothing in it. Stage groups had been backfilled
 * by a one-off migration and the starter segments by a manual script, neither
 * of which can run for a workspace created later.
 *
 * Idempotent by design so it can also repair an existing workspace: every step
 * checks for what it would create first.
 */

import { ensureDefaultLostReasons } from "../pipelines/default-lost-reasons";

/**
 * Options for every interactive `$transaction` that wraps seedWorkspaceDefaults.
 * Prisma's 5 s default is too short over a remote Postgres: the seed is a
 * handful of round-trips and a ~180 ms RTT used to tip register into
 * "Transaction already closed".
 */
export const WORKSPACE_TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 } as const;

/** The default sales pipeline's stages. `groupKey` is what the inbound-message
 *  automation looks up ("new" on arrival, "contacted" once we reply), so those
 *  two keys must exist for it to work. */
export const DEFAULT_STAGES = [
  { key: "new",        label: "New",        labelAr: "جديد",       color: "info",   order: 0, groupKey: "new",        slaMinutes: 60 * 4,  isTerminal: false, isWon: false },
  { key: "contacted",  label: "Contacted",  labelAr: "تم التواصل", color: "info",   order: 1, groupKey: "contacted",  slaMinutes: 60 * 24, isTerminal: false, isWon: false },
  { key: "interested", label: "Interested", labelAr: "مهتم",       color: "accent", order: 2, groupKey: "interested", slaMinutes: 60 * 48, isTerminal: false, isWon: false },
  { key: "waiting",    label: "Waiting",    labelAr: "بالانتظار",  color: "warn",   order: 3, groupKey: "waiting",    slaMinutes: 60 * 72, isTerminal: false, isWon: false },
  { key: "won",        label: "Won",        labelAr: "تم الفوز",   color: "ok",     order: 4, groupKey: "won",        slaMinutes: null,    isTerminal: true,  isWon: true  },
  { key: "lost",       label: "Lost",       labelAr: "خسارة",      color: "bad",    order: 5, groupKey: "lost",       slaMinutes: null,    isTerminal: true,  isWon: false },
] as const;

/** Property-based smart groups — evaluated live from contact fields. */
export const STARTER_SEGMENTS = [
  { name: "All leads", nameAr: "العملاء المحتملون", color: "30",  filter: { lifecycle: ["lead"] } },
  { name: "Customers", nameAr: "العملاء",           color: "150", filter: { lifecycle: ["customer"] } },
  { name: "Has phone", nameAr: "لديهم هاتف",        color: "240", filter: { hasPhone: true } },
  { name: "No phone",  nameAr: "بدون هاتف",         color: "320", filter: { hasPhone: false } },
] as const;

/** respond.io parity: default contact lifecycle stages (same set as the parity migration). */
export const DEFAULT_LIFECYCLE_STAGES = [
  { key: "lead",     name: "New Lead", emoji: "🆕", position: 0, kind: "active", isDefault: true,  isWon: false },
  { key: "hot_lead", name: "Hot Lead", emoji: "🔥", position: 1, kind: "active", isDefault: false, isWon: false },
  { key: "customer", name: "Customer", emoji: "🤩", position: 2, kind: "active", isDefault: false, isWon: true  },
  { key: "churned",  name: "Churned",  emoji: "🥶", position: 3, kind: "lost",   isDefault: false, isWon: false },
] as const;

/** respond.io parity: default conversation closing categories (same set as the parity migration). */
export const DEFAULT_CLOSING_CATEGORIES = [
  { name: "Sales Inquiry",   description: "The customer asked about buying, prices or products.", outcome: "neutral", position: 0 },
  { name: "General Inquiry", description: "The customer asked general questions (location, hours, policies) with no sign of buying.", outcome: "neutral", position: 1 },
  { name: "Payment Issue",   description: "A problem with a payment or an invoice.", outcome: "neutral", position: 2 },
  { name: "Others",          description: "Use only when no other category fits (spam, wrong person, unrelated).", outcome: "neutral", position: 3 },
] as const;

/** Stage colour token → the hue string segments use for their accent. */
const HUE_BY_STAGE_COLOR: Record<string, string> = {
  ok: "150",
  bad: "0",
  warn: "30",
  accent: "270",
  info: "210",
};

/** One smart group per pipeline stage: "contacts with a deal sitting here". */
export function stageSegmentsFor(
  stages: ReadonlyArray<{ key: string; label: string; labelAr: string; color: string; isTerminal: boolean }>,
) {
  return stages.map((s) => ({
    name: s.isTerminal ? `${s.label} deals` : s.label,
    nameAr: s.isTerminal ? `صفقات ${s.labelAr}` : s.labelAr,
    color: HUE_BY_STAGE_COLOR[s.color] ?? "210",
    filter: { stageAny: [s.key] },
  }));
}

/** The subset of Prisma we need — satisfied by both the client and a `$transaction` handle. */
interface DefaultsClient {
  pipeline: {
    findFirst(args: unknown): Promise<{ id: string } | null>;
    create(args: unknown): Promise<{ id: string }>;
  };
  ticketStage: {
    findMany(args: unknown): Promise<Array<{ key: string }>>;
    createMany(args: unknown): Promise<unknown>;
  };
  lostReason: {
    count(args: unknown): Promise<number>;
    createMany(args: unknown): Promise<unknown>;
  };
  segment: {
    findMany(args: unknown): Promise<Array<{ name: string }>>;
    createMany(args: unknown): Promise<unknown>;
  };
  /** Optional so older hand-built clients (specs) still satisfy the type. */
  lifecycleStage?: {
    findMany(args: unknown): Promise<Array<{ key: string; isDefault?: boolean }>>;
    createMany(args: unknown): Promise<unknown>;
  };
  closingCategory?: {
    findMany(args: unknown): Promise<Array<{ name: string }>>;
    createMany(args: unknown): Promise<unknown>;
  };
}

/**
 * respond.io parity: the default lifecycle stages and closing categories.
 * Idempotent: only missing keys/names are inserted, and a seeded stage is
 * the default only when the workspace has no default yet.
 */
export async function seedParityDefaults(
  db: Pick<DefaultsClient, "lifecycleStage" | "closingCategory">,
  workspaceId: string,
): Promise<{ lifecycleStagesCreated: number; closingCategoriesCreated: number }> {
  let lifecycleStagesCreated = 0;
  let closingCategoriesCreated = 0;
  if (db.lifecycleStage) {
    const have = await db.lifecycleStage.findMany({ where: { workspaceId }, select: { key: true, isDefault: true } });
    const keys = new Set(have.map((s) => s.key));
    const hasDefault = have.some((s) => s.isDefault);
    const missing = DEFAULT_LIFECYCLE_STAGES.filter((s) => !keys.has(s.key));
    if (missing.length) {
      await db.lifecycleStage.createMany({
        data: missing.map((s) => ({ workspaceId, ...s, isDefault: s.isDefault && !hasDefault })),
        skipDuplicates: true,
      });
    }
    lifecycleStagesCreated = missing.length;
  }
  if (db.closingCategory) {
    const have = new Set(
      (await db.closingCategory.findMany({ where: { workspaceId }, select: { name: true } })).map((c) => c.name),
    );
    const missing = DEFAULT_CLOSING_CATEGORIES.filter((c) => !have.has(c.name));
    if (missing.length) {
      await db.closingCategory.createMany({
        data: missing.map((c) => ({ workspaceId, ...c })),
        skipDuplicates: true,
      });
    }
    closingCategoriesCreated = missing.length;
  }
  return { lifecycleStagesCreated, closingCategoriesCreated };
}

export interface WorkspaceDefaultsResult {
  pipelineId: string;
  stagesCreated: number;
  segmentsCreated: number;
}

/**
 * Create the default pipeline, its stages, and the starter + per-stage smart
 * groups for `workspaceId`. Safe to re-run: existing rows are left alone.
 *
 * Pass a transaction handle when the caller is already inside one, so a failed
 * provisioning rolls the defaults back with it.
 */
export async function seedWorkspaceDefaults(
  db: DefaultsClient,
  workspaceId: string,
): Promise<WorkspaceDefaultsResult> {
  let pipeline = await db.pipeline.findFirst({
    where: { workspaceId, key: "sales" },
    select: { id: true },
  });
  if (!pipeline) {
    pipeline = await db.pipeline.create({
      data: {
        workspaceId,
        key: "sales",
        name: "Sales",
        nameAr: "المبيعات",
        isDefault: true,
      },
      select: { id: true },
    });
  }

  const haveStages = new Set(
    (await db.ticketStage.findMany({ where: { workspaceId }, select: { key: true } })).map(
      (s) => s.key,
    ),
  );
  const newStages = DEFAULT_STAGES.filter((s) => !haveStages.has(s.key));
  if (newStages.length > 0) {
    await db.ticketStage.createMany({
      data: newStages.map((s) => ({
        workspaceId,
        pipelineId: pipeline.id,
        key: s.key,
        label: s.label,
        labelAr: s.labelAr,
        color: s.color,
        order: s.order,
        groupKey: s.groupKey,
        slaMinutes: s.slaMinutes,
        isTerminal: s.isTerminal,
        isWon: s.isWon,
      })),
    });
  }
  const stagesCreated = newStages.length;

  await ensureDefaultLostReasons(db, workspaceId, pipeline.id);

  const haveSegments = new Set(
    (await db.segment.findMany({ where: { workspaceId }, select: { name: true } })).map(
      (s) => s.name,
    ),
  );
  const newSegments: Array<(typeof STARTER_SEGMENTS)[number] | ReturnType<typeof stageSegmentsFor>[number]> = [];
  for (const seg of [...STARTER_SEGMENTS, ...stageSegmentsFor(DEFAULT_STAGES)]) {
    if (haveSegments.has(seg.name)) continue;
    haveSegments.add(seg.name);
    newSegments.push(seg);
  }
  if (newSegments.length > 0) {
    await db.segment.createMany({
      data: newSegments.map((seg) => ({
        workspaceId,
        name: seg.name,
        nameAr: seg.nameAr,
        color: seg.color,
        origin: "crm",
        filter: JSON.stringify(seg.filter),
      })),
    });
  }
  const segmentsCreated = newSegments.length;

  await seedParityDefaults(db, workspaceId);

  return { pipelineId: pipeline.id, stagesCreated, segmentsCreated };
}
