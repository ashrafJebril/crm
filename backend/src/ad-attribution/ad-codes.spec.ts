import { readFileSync } from "fs";
import { join } from "path";
import { makeFakePrisma } from "../channels/test-prisma";
import { CODES_MAX, codeMatcher, parseCodes } from "./ad-codes";
import { AdCodesService, CODE_HITS_MAX } from "./ad-codes.service";
import { AD_MESSAGE_TEXT_MAX, AdSourcesService } from "./ad-sources.service";

const keyOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { getResponse?: () => { message?: string } }).getResponse?.().message ?? "threw";
  }
  return null;
};

describe("message codes (pure)", () => {
  it("parses commas and whitespace, keeps the first spelling, drops repeats", () => {
    expect(parseCodes("K1, k2  K3,,k1\nPROMO-5")).toEqual(["K1", "k2", "K3", "PROMO-5"]);
    expect(parseCodes(undefined)).toEqual([]);
    expect(parseCodes("")).toEqual([]);
    expect(parseCodes(" , ")).toEqual([]);
  });

  it("refuses a token that is not a code, and too many codes", () => {
    // One character would match most messages; `%` and `_` are ILIKE wildcards.
    for (const bad of ["K", "K_1", "50%", "-K1", "a".repeat(21), "كود", "K1;DROP"]) {
      expect({ bad, key: keyOf(() => parseCodes(bad)) }).toEqual({ bad, key: "ads.codes_invalid" });
    }
    expect(keyOf(() => parseCodes(["K1"]))).toBe("ads.codes_invalid");
    const many = Array.from({ length: CODES_MAX + 1 }, (_, i) => `K${i + 10}`);
    expect(keyOf(() => parseCodes(many.join(",")))).toBe("ads.codes_invalid");
    expect(parseCodes(many.slice(1).join(","))).toHaveLength(CODES_MAX);
  });

  it("matches a whole token in any letter case, and the first one by position", () => {
    const match = codeMatcher(["K1", "K2", "PROMO-5"]);
    expect(match("مرحبا، أريد التسجيل K1")).toBe("K1");
    expect(match("(k2)")).toBe("K2");
    expect(match("K2 then K1")).toBe("K2");
    expect(match("promo-5!")).toBe("PROMO-5");
    // Inside a longer word or number, in any script: not the code.
    for (const text of ["K10", "OK1", "BK1x", "كودK1", "K1٢", "", null, undefined]) {
      expect({ text, code: match(text) }).toEqual({ text, code: null });
    }
    // A longer code is not shadowed by a shorter one it starts with.
    expect(codeMatcher(["K1", "K10"])("code K10")).toBe("K10");
    expect(codeMatcher([])("K1")).toBeNull();
  });
});

describe("GET /ad-sources/codes", () => {
  const day = (d: number, h = 9) => new Date(Date.UTC(2026, 10, d, h));
  let n = 0;
  const msg = (conversationId: string, from: string, body: string, createdAt: Date, workspaceId = "ws1") => ({
    id: `m${++n}`,
    workspaceId,
    conversationId,
    from,
    body,
    t: "09:00",
    createdAt,
  });
  const conv = (id: string, channel: string, adSourceId: string | null = null, workspaceId = "ws1") => ({
    id,
    workspaceId,
    contactId: `contact-${id}`,
    channel,
    adSourceId,
  });
  const Q = { from: "2026-11-01", to: "2026-11-30" };

  const seed = () =>
    makeFakePrisma({
      workspace: [{ id: "ws1", timezone: "UTC" }],
      conversation: [
        conv("c1", "whatsapp", "ad-1"),
        conv("c2", "instagram"),
        conv("c3", "whatsapp"),
        conv("c4", "facebook"),
        conv("c5", "whatsapp"),
        conv("c6", "facebook"),
        conv("c7", "whatsapp", null, "ws2"),
        conv("c8", "whatsapp"),
      ],
      message: [
        // c1: first customer message carries K1; it also came from an ad.
        msg("c1", "them", "مرحبا، أريد التسجيل K1", day(10)),
        msg("c1", "them", "K2", day(11)),
        // c2: any letter case, no referral (Instagram).
        msg("c2", "them", "hi k2 please", day(11)),
        // c3: the code comes in a later message: not a first touch.
        msg("c3", "them", "Hello", day(9)),
        msg("c3", "them", "K1", day(12)),
        // c4: the first customer message is before the range.
        msg("c4", "them", "K1", new Date(Date.UTC(2026, 9, 1))),
        msg("c4", "them", "K1 again", day(5)),
        // c5: substrings only.
        msg("c5", "them", "OK12 BK1 K10", day(6)),
        // c6: our own message is not the customer's; two codes → the first in the text.
        msg("c6", "human", "Send K1 to register", day(7, 8)),
        msg("c6", "them", "K3 and K1", day(7, 9)),
        // c7: another workspace.
        msg("c7", "them", "K1", day(10), "ws2"),
        // c8: the day after the range.
        msg("c8", "them", "K1", new Date(Date.UTC(2026, 11, 1, 0, 0, 1))),
      ],
    });

  it("counts a conversation for the code its first customer message carries", async () => {
    const prisma = seed();
    const res = await new AdCodesService(prisma).report("ws1", { ...Q, codes: "K1, k2 K3,K9" });
    expect(res).toEqual({
      range: { from: "2026-11-01", to: "2026-11-30", tz: "UTC" },
      codes: [
        { code: "K1", conversations: 1, fromAds: 1, byChannel: { whatsapp: 1 }, leads: 0, reached: {} },
        { code: "k2", conversations: 1, fromAds: 0, byChannel: { instagram: 1 }, leads: 0, reached: {} },
        { code: "K3", conversations: 1, fromAds: 0, byChannel: { facebook: 1 }, leads: 0, reached: {} },
        { code: "K9", conversations: 0, fromAds: 0, byChannel: {}, leads: 0, reached: {} },
      ],
      truncated: false,
      // This workspace has no pipeline (ad-funnel.spec.ts covers the stage figures).
      pipeline: null,
      unavailable: "no_pipeline",
    });
    // Reads only: nothing is written.
    for (const model of ["message", "conversation"] as const) {
      expect(prisma[model].update.mock.calls).toHaveLength(0);
      expect(prisma[model].updateMany.mock.calls).toHaveLength(0);
    }
  });

  it("no codes: an empty report without reading messages; bad input is 400", async () => {
    const prisma = seed();
    const svc = new AdCodesService(prisma);
    expect(await svc.report("ws1", Q)).toEqual({ range: { ...Q, tz: "UTC" }, codes: [], truncated: false, pipeline: null, unavailable: null });
    expect(prisma.message.findMany.mock.calls).toHaveLength(0);
    await expect(svc.report("ws1", { ...Q, codes: "K" })).rejects.toMatchObject({ response: { message: "ads.codes_invalid" } });
    await expect(svc.report("ws1", { from: "2026-11-30", to: "2026-11-01", codes: "K1" })).rejects.toMatchObject({
      response: { message: "ads.range_invalid" },
    });
  });

  it("flags a report that hit the message cap", async () => {
    const prisma = makeFakePrisma({
      workspace: [{ id: "ws1", timezone: "UTC" }],
      conversation: [conv("c1", "whatsapp")],
      message: Array.from({ length: CODE_HITS_MAX + 1 }, (_, i) => msg("c1", "them", "K1", new Date(day(2).getTime() + i * 1000))),
    });
    const res = await new AdCodesService(prisma).report("ws1", { ...Q, codes: "K1" });
    expect(res.truncated).toBe(true);
    expect(res.codes).toEqual([{ code: "K1", conversations: 1, fromAds: 0, byChannel: { whatsapp: 1 }, leads: 0, reached: {} }]);
    expect(prisma.message.findMany.mock.calls[0][0].take).toBe(CODE_HITS_MAX + 1);
  });
});

describe("GET /ad-sources/:id/conversations carries the referral message's text", () => {
  it("the text as sent, cut to the cap; null when empty", async () => {
    const at = (h: number) => new Date(Date.UTC(2026, 10, 10, h));
    const long = "ك".repeat(AD_MESSAGE_TEXT_MAX + 5);
    const prisma = makeFakePrisma({
      workspace: [{ id: "ws1", timezone: "UTC" }],
      adSource: [{ id: "ad-1", workspaceId: "ws1", sourceType: "ad", sourceId: "111" }],
      contact: [{ id: "p1", workspaceId: "ws1", name: "Sara" }],
      conversation: [
        { id: "c1", workspaceId: "ws1", contactId: "p1", channel: "whatsapp", channelId: null, status: "human", assigneeId: null },
      ],
      message: [
        { id: "m1", workspaceId: "ws1", conversationId: "c1", from: "them", body: "  مرحبا K1  ", createdAt: at(1) },
        { id: "m2", workspaceId: "ws1", conversationId: "c1", from: "them", body: long, createdAt: at(2) },
        { id: "m3", workspaceId: "ws1", conversationId: "c1", from: "them", body: "", createdAt: at(3) },
      ],
      adReferral: [1, 2, 3].map((i) => ({
        id: `r${i}`,
        workspaceId: "ws1",
        adSourceId: "ad-1",
        conversationId: "c1",
        contactId: "p1",
        messageId: `m${i}`,
        provider: "meta",
        firstTouch: i === 1,
        referredAt: at(i),
      })),
    });
    const res = await new AdSourcesService(prisma).conversations("ws1", "ad-1", undefined, { from: "2026-11-10", to: "2026-11-10" });
    expect(res.items.map((i) => i.messageText)).toEqual([null, `${"ك".repeat(AD_MESSAGE_TEXT_MAX)}…`, "مرحبا K1"]);
  });
});

describe("ad referral raw and events migration", () => {
  const prismaDir = join(__dirname, "..", "..", "prisma");
  const sql = readFileSync(join(prismaDir, "migrations", "20261209120000_ad_referral_raw_and_events", "migration.sql"), "utf8");
  const code = sql
    .split(/\r?\n/)
    .map((l) => l.replace(/--.*$/, ""))
    .join("\n");

  it("adds two nullable columns, frees messageId, and one unique index: idempotent, nothing else", () => {
    const statements = code
      .split(";")
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    expect(statements).toEqual([
      "SET lock_timeout = '5s'",
      'ALTER TABLE "AdReferral" ADD COLUMN IF NOT EXISTS "eventKey" TEXT, ADD COLUMN IF NOT EXISTS "referralRaw" JSONB, ALTER COLUMN "messageId" DROP NOT NULL',
      'CREATE UNIQUE INDEX IF NOT EXISTS "AdReferral_eventKey_key" ON "AdReferral"("eventKey")',
    ]);
  });

  it("schema.prisma declares the column", () => {
    const schema = readFileSync(join(prismaDir, "schema.prisma"), "utf8");
    const model = schema.match(/model AdReferral \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(model).toMatch(/referralRaw\s+Json\?/);
    expect(model).toMatch(/eventKey\s+String\?\s+@unique/);
    expect(model).toMatch(/messageId\s+String\?\s+@unique/);
    // A touch still goes with its message: the foreign key keeps ON DELETE CASCADE.
    expect(model).toMatch(/message\s+Message\?\s+@relation\("MessageAdReferral", fields: \[messageId\], references: \[id\], onDelete: Cascade\)/);
  });
});
