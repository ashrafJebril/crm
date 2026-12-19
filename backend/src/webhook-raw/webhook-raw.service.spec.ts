/* eslint-disable @typescript-eslint/no-explicit-any */
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { findStandaloneReferral, RAW_RETENTION_DAYS, WebhookRawService } from "./webhook-raw.service";
import { WebhookRawController } from "./webhook-raw.controller";
import { SuperAdminGuard } from "../admin/super-admin.guard";
import { ROUTE_PERMISSIONS } from "../permissions/permission-map";

function mockPrisma() {
  const rows: any[] = [];
  return {
    rows,
    webhookEventRaw: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `raw_${rows.length + 1}`, receivedAt: new Date(), processedAt: null, error: null, ...data };
        rows.push(row);
        return { id: row.id };
      }),
      update: jest.fn(async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id), data)),
      findUnique: jest.fn(async ({ where }: any) => rows.find((r) => r.id === where.id) ?? null),
      deleteMany: jest.fn(async () => ({ count: 3 })),
    },
    $queryRaw: jest.fn(async () => [] as any[]),
  };
}

const PAGE_BODY = { object: "page", entry: [{ id: "PAGE", messaging: [{ sender: { id: "U" }, recipient: { id: "PAGE" }, message: { mid: "m1", text: "hi" } }] }] };

describe("WebhookRawService", () => {
  it("stores the body before processing and marks it processed with the single workspace", async () => {
    const prisma = mockPrisma();
    const svc = new WebhookRawService(prisma as any);
    const seen: string[] = [];
    const out = await svc.run("meta_page", PAGE_BODY, async (ctx) => {
      seen.push(prisma.rows.length ? "stored-first" : "not-stored");
      ctx.workspaceIds.add("ws1");
      return { ok: true };
    });
    expect(out).toEqual({ ok: true });
    expect(seen).toEqual(["stored-first"]);
    expect(prisma.rows[0]).toMatchObject({ provider: "meta_page", payload: PAGE_BODY, workspaceId: "ws1", error: null });
    expect(prisma.rows[0].processedAt).toBeInstanceOf(Date);
  });

  it("records the error and rethrows (Meta retries)", async () => {
    const prisma = mockPrisma();
    const svc = new WebhookRawService(prisma as any);
    await expect(
      svc.run("meta_whatsapp", { object: "whatsapp_business_account" }, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(prisma.rows[0].error).toBe("Error: boom");
  });

  it("keeps no workspace when the body touched several", async () => {
    const prisma = mockPrisma();
    const svc = new WebhookRawService(prisma as any);
    await svc.run("meta_page", {}, async (ctx) => {
      ctx.workspaceIds.add("a");
      ctx.workspaceIds.add("b");
    });
    expect(prisma.rows[0].workspaceId).toBeNull();
  });

  it("a failed store never blocks processing", async () => {
    const prisma = mockPrisma();
    prisma.webhookEventRaw.create.mockRejectedValueOnce(new Error("db down"));
    const svc = new WebhookRawService(prisma as any);
    await expect(svc.run("meta_page", {}, async () => "processed")).resolves.toBe("processed");
    expect(prisma.webhookEventRaw.update).not.toHaveBeenCalled();
  });

  it("replays a stored body through its registered processor (replay flag set)", async () => {
    const prisma = mockPrisma();
    const svc = new WebhookRawService(prisma as any);
    await svc.store("meta_page", PAGE_BODY);
    const processor = jest.fn(async (_p: unknown, ctx: any) => {
      ctx.workspaceIds.add("ws1");
      return { ok: true, processed: 1 };
    });
    svc.register("meta_page", processor);
    const out = await svc.replay("raw_1");
    expect(out).toEqual({ id: "raw_1", provider: "meta_page", result: { ok: true, processed: 1 } });
    expect(processor).toHaveBeenCalledWith(PAGE_BODY, expect.objectContaining({ replay: true }));
    expect(prisma.rows[0].processedAt).toBeInstanceOf(Date);
  });

  it("replay: unknown id → 404, no processor → 400", async () => {
    const prisma = mockPrisma();
    const svc = new WebhookRawService(prisma as any);
    await expect(svc.replay("nope")).rejects.toBeInstanceOf(NotFoundException);
    await svc.store("meta_whatsapp", {});
    await expect(svc.replay("raw_1")).rejects.toBeInstanceOf(BadRequestException);
  });

  it("sweeps rows older than 30 days", async () => {
    const prisma = mockPrisma();
    const svc = new WebhookRawService(prisma as any);
    const now = new Date("2026-12-19T00:00:00Z");
    expect(await svc.sweep(now)).toBe(3);
    const cutoff = (prisma.webhookEventRaw.deleteMany.mock.calls as any[])[0][0].where.receivedAt.lt as Date;
    expect(now.getTime() - cutoff.getTime()).toBe(RAW_RETENTION_DAYS * 86_400_000);
  });

  it("finds a standalone referral via jsonb containment and picks the referral-only event", async () => {
    const prisma = mockPrisma();
    const at = Date.parse("2026-12-19T10:00:00Z");
    prisma.$queryRaw.mockResolvedValueOnce([
      {
        receivedAt: new Date(at),
        payload: {
          object: "page",
          entry: [{ id: "PAGE", messaging: [{ sender: { id: "U" }, recipient: { id: "PAGE" }, timestamp: at, referral: { source: "ADS", ad_id: "123" } }] }],
        },
      },
    ]);
    const svc = new WebhookRawService(prisma as any);
    const hit = await svc.recentStandaloneReferral("U", "PAGE", new Date(at - 60_000));
    expect(hit).toEqual({ referral: { source: "ADS", ad_id: "123" }, at: new Date(at) });
    const sqlValues = (prisma.$queryRaw.mock.calls as any[])[0].slice(1) as unknown[];
    expect(sqlValues).toContain(JSON.stringify({ entry: [{ messaging: [{ sender: { id: "U" }, recipient: { id: "PAGE" } }] }] }));
  });

  it("a lookup failure is null", async () => {
    const prisma = mockPrisma();
    prisma.$queryRaw.mockRejectedValueOnce(new Error("x"));
    expect(await new WebhookRawService(prisma as any).recentStandaloneReferral("U", "P", new Date())).toBeNull();
  });
});

describe("findStandaloneReferral", () => {
  it("ignores referrals carried on a message or for another sender", () => {
    const body = {
      entry: [
        {
          messaging: [
            { sender: { id: "U" }, recipient: { id: "P" }, message: { mid: "m" }, referral: { ad_id: "1" } },
            { sender: { id: "X" }, recipient: { id: "P" }, referral: { ad_id: "2" } },
          ],
        },
      ],
    };
    expect(findStandaloneReferral(body, "U", "P")).toBeNull();
    expect(findStandaloneReferral(body, "X", "P")).toEqual({ referral: { ad_id: "2" }, timestamp: null });
    expect(findStandaloneReferral(null, "U", "P")).toBeNull();
  });
});

describe("WebhookRawController", () => {
  it("is super-admin only and permission-mapped", () => {
    expect(Reflect.getMetadata("__guards__", WebhookRawController)).toContain(SuperAdminGuard);
    expect(ROUTE_PERMISSIONS["POST /admin/webhook-raw/:id/replay"]).toBe("authenticated");
  });
  it("delegates replay", async () => {
    const raw = { replay: jest.fn(async () => ({ id: "r" })) };
    expect(await new WebhookRawController(raw as any).replay("r")).toEqual({ id: "r" });
  });
});
