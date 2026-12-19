import type { TriggerContact } from "../parity/parity-triggers";

/** The Prisma surface the loader needs (the app client, a tx or a test fake). */
interface TriggerContactDb {
  contact: { findMany(args: unknown): Promise<unknown[]> };
}

interface LoadedRow {
  id: string;
  name: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  email: string | null;
  lifecycle: string;
  tags: string;
  ownerId: string | null;
  blockedAt: Date | null;
  fieldValues?: Array<{ value: unknown; def?: { key: string; archivedAt: Date | null } | null }>;
}

function parseTags(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * respond.io parity: the `contact` object every contact-driven workflow
 * trigger carries — the standard fields plus `fields` = {customFieldKey: value}
 * so a workflow condition can read `trigger.contact.fields.city`.
 */
export function toTriggerContact(row: LoadedRow): TriggerContact {
  const fields: Record<string, unknown> = {};
  for (const fv of row.fieldValues ?? []) {
    if (fv.def && !fv.def.archivedAt) fields[fv.def.key] = fv.value;
  }
  return {
    id: row.id,
    name: row.name,
    firstName: row.firstName,
    lastName: row.lastName,
    phone: row.phone,
    email: row.email,
    lifecycle: row.lifecycle || null,
    tags: parseTags(row.tags ?? "[]"),
    ownerId: row.ownerId,
    blocked: !!row.blockedAt,
    fields,
  };
}

const SELECT = {
  id: true,
  name: true,
  firstName: true,
  lastName: true,
  phone: true,
  email: true,
  lifecycle: true,
  tags: true,
  ownerId: true,
  blockedAt: true,
  fieldValues: { select: { value: true, def: { select: { key: true, archivedAt: true } } } },
} as const;

/** Trigger payload contacts by id (missing ids are simply absent). Never throws. */
export async function loadTriggerContacts(
  db: TriggerContactDb,
  workspaceId: string,
  ids: string[],
): Promise<Map<string, TriggerContact>> {
  const out = new Map<string, TriggerContact>();
  const unique = [...new Set(ids)];
  if (!unique.length) return out;
  try {
    const rows = (await db.contact.findMany({
      where: { workspaceId, id: { in: unique } },
      select: SELECT,
    })) as LoadedRow[];
    for (const r of rows ?? []) out.set(r.id, toTriggerContact(r));
  } catch {
    // A trigger payload must never fail the write that produced it.
  }
  return out;
}

export async function loadTriggerContact(
  db: TriggerContactDb,
  workspaceId: string,
  id: string,
): Promise<TriggerContact | null> {
  return (await loadTriggerContacts(db, workspaceId, [id])).get(id) ?? null;
}
