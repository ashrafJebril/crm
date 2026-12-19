/**
 * Specs only (not a runtime file): adds the respond.io parity models the
 * orders / CAPI / ad-metrics code reads to the in-memory Prisma double from
 * `channels/test-prisma.ts` (order, capiSettings, capiEvent,
 * conversationEvent, lifecycleStage, contactLifecycleHistory), with the
 * CapiEvent (workspaceId, eventName, eventId) unique throwing P2002.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { matches, makeFakePrisma } from "../channels/test-prisma";

type Row = Record<string, any>;
let seq = 0;

const UNIQUES: Record<string, string[][]> = {
  capiEvent: [["workspaceId", "eventName", "eventId"]],
  capiSettings: [["workspaceId"]],
  order: [["publicId"]],
};

const DEFAULTS: Record<string, () => Row> = {
  order: () => ({
    publicId: `pub-${++seq}-${Math.random().toString(36).slice(2, 8)}`,
    attributionModel: "last_touch",
    currency: "JOD",
    status: "paid",
    items: null,
    note: null,
    createdByType: "user",
    createdById: null,
    adReferralId: null,
    conversationId: null,
  }),
  capiEvent: () => ({
    orderId: null,
    contactId: null,
    conversationId: null,
    adReferralId: null,
    payload: {},
    status: "queued",
    attempts: 0,
    nextAttemptAt: new Date(),
    responseCode: null,
    responseBody: null,
    error: null,
    sentAt: null,
  }),
  capiSettings: () => ({
    enabled: false,
    datasetId: null,
    accessTokenEnc: null,
    leadStageKey: null,
    purchaseOnOrder: true,
    defaultCurrency: "JOD",
    testEventCode: null,
    attributionWindowDays: 7,
  }),
  conversationEvent: () => ({ data: {}, actorId: null, contactId: null }),
  lifecycleStage: () => ({ kind: "active", isDefault: false, isWon: false, archivedAt: null, position: 0 }),
  contactLifecycleHistory: () => ({ adReferralId: null, conversationId: null, actorId: null }),
};

const p2002 = () => Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
const p2025 = () => Object.assign(new Error("Record not found"), { code: "P2025" });

function sortRows(rows: Row[], orderBy: any): Row[] {
  if (!orderBy) return rows;
  const list = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((a, b) => {
    for (const o of list) {
      const [k, dir] = Object.entries(o)[0] as [string, string];
      const av = a[k] instanceof Date ? a[k].getTime() : a[k];
      const bv = b[k] instanceof Date ? b[k].getTime() : b[k];
      if (av === bv) continue;
      const cmp = av > bv ? 1 : -1;
      return dir === "desc" ? -cmp : cmp;
    }
    return 0;
  });
}

function pick(row: Row, select?: Record<string, unknown>): Row {
  if (!select) return { ...row };
  const out: Row = {};
  for (const [k, v] of Object.entries(select)) if (v) out[k] = row[k];
  return out;
}

function apply(row: Row, data: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(data ?? {})) {
    if (v === undefined) continue;
    if (v && typeof v === "object" && ["DbNull", "JsonNull"].includes((v as object).constructor?.name)) {
      out[k] = null;
      continue;
    }
    if (v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v) && "increment" in v) {
      out[k] = (row[k] ?? 0) + (v as any).increment;
      continue;
    }
    out[k] = v;
  }
  return out;
}

export function withParityModels<T extends { db: Record<string, Row[]> }>(prisma: T): T & Record<string, any> {
  const db = prisma.db;
  const model = (name: string) => {
    const rows = () => (db[name] ??= []);
    const clash = (row: Row, except?: Row) =>
      (UNIQUES[name] ?? []).some((keys) =>
        rows().some((o) => o !== except && keys.every((k) => o[k] !== undefined && o[k] === row[k])),
      );
    const where = (w: any) => rows().filter((x) => matches(x, w, db, name));
    return {
      findMany: jest.fn(async (a: any = {}) => {
        let r = sortRows(where(a.where), a.orderBy);
        if (a.skip) r = r.slice(a.skip);
        if (a.take) r = r.slice(0, a.take);
        return r.map((x) => pick(x, a.select));
      }),
      findFirst: jest.fn(async (a: any = {}) => {
        const r = sortRows(where(a.where), a.orderBy)[0];
        return r ? pick(r, a.select) : null;
      }),
      findUnique: jest.fn(async (a: any = {}) => {
        const r = where(a.where)[0];
        return r ? pick(r, a.select) : null;
      }),
      count: jest.fn(async (a: any = {}) => where(a.where).length),
      create: jest.fn(async (a: any) => {
        const row: Row = {
          id: a.data.id ?? `${name}_${++seq}`,
          ...(DEFAULTS[name]?.() ?? {}),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...apply({}, a.data),
        };
        if (clash(row)) throw p2002();
        rows().push(row);
        return pick(row, a.select);
      }),
      update: jest.fn(async (a: any) => {
        const row = where(a.where)[0];
        if (!row) throw p2025();
        Object.assign(row, apply(row, a.data), { updatedAt: new Date() });
        return pick(row, a.select);
      }),
      updateMany: jest.fn(async (a: any) => {
        const hit = where(a.where);
        for (const row of hit) Object.assign(row, apply(row, a.data), { updatedAt: new Date() });
        return { count: hit.length };
      }),
      upsert: jest.fn(async (a: any) => {
        const row = where(a.where)[0];
        if (row) {
          Object.assign(row, apply(row, a.update), { updatedAt: new Date() });
          return { ...row };
        }
        const created: Row = {
          id: `${name}_${++seq}`,
          ...(DEFAULTS[name]?.() ?? {}),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...apply({}, a.create),
        };
        rows().push(created);
        return { ...created };
      }),
    };
  };
  const p = prisma as T & Record<string, any>;
  for (const name of ["order", "capiSettings", "capiEvent", "conversationEvent", "lifecycleStage", "contactLifecycleHistory"]) {
    db[name] ??= [];
    (p as Record<string, any>)[name] = model(name);
  }
  return p;
}

/** A fake Prisma with the channel double's models plus the parity ones. */
export function makeParityPrisma(seed: Record<string, Row[]> = {}) {
  return withParityModels(makeFakePrisma(seed as never));
}

/** A `fetch` double replying with `status` and a JSON body (or throwing). */
export function fakeFetch(replies: Array<{ status: number; body: unknown } | Error>) {
  const calls: Array<{ url: string; body: any }> = [];
  let i = 0;
  const fn = jest.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    const r = replies[Math.min(i++, replies.length - 1)];
    if (r instanceof Error) throw r;
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      text: async () => JSON.stringify(r.body),
    } as unknown as Response;
  });
  return { fn, calls };
}
