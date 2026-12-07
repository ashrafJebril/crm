import "reflect-metadata";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { makeFakePrisma } from "../channels/test-prisma";
import { PrismaService } from "../prisma/prisma.service";
import { LoyaltyOtpController } from "./loyalty-otp.controller";
import { LoyaltyOtpLedger } from "./loyalty-otp-ledger";
import { LoyaltyOtpService } from "./loyalty-otp.service";
import { ZernioClient } from "./zernio.client";

/**
 * Loyalty OTP over real HTTP: the controller with main.ts's ValidationPipe
 * and global prefix, the real ZernioClient against a local Zernio stub, and
 * the in-memory Prisma double. What loyalty sees, end to end.
 */

type Seen = { method: string; url: string; headers: IncomingMessage["headers"]; body: unknown };
type Answer = { status: number; body: unknown; delayMs?: number };

const SECRET = "loyalty-test-secret-0123456789";
const ENV = {
  LOYALTY_OTP_SECRET: SECRET,
  LOYALTY_OTP_WORKSPACE_ID: "ws1",
  ZERNIO_API_KEY: "zz-test-key",
};

describe("POST /api/webhooks/loyalty/otp (HTTP)", () => {
  let app: INestApplication;
  let stub: Server;
  let base: string;
  let prisma: ReturnType<typeof makeFakePrisma>;
  const seen: Seen[] = [];
  const answers: Answer[] = [];
  const saved: Record<string, string | undefined> = {};
  const timers: NodeJS.Timeout[] = [];

  beforeAll(async () => {
    stub = createServer((req: IncomingMessage, res: ServerResponse) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: raw ? JSON.parse(raw) : null });
        const a = answers.shift() ?? { status: 201, body: { messageId: `zm${seen.length}` } };
        const send = () => {
          if (res.destroyed) return;
          res.writeHead(a.status, { "content-type": "application/json" });
          res.end(JSON.stringify(a.body));
        };
        if (a.delayMs) timers.push(setTimeout(send, a.delayMs));
        else send();
      });
    });
    await new Promise<void>((r) => stub.listen(0, "127.0.0.1", () => r()));
    const stubPort = (stub.address() as AddressInfo).port;

    for (const [k, v] of Object.entries({ ...ENV, ZERNIO_BASE_URL: `http://127.0.0.1:${stubPort}/api/v1` })) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }

    prisma = makeFakePrisma({
      channel: [
        {
          id: "ch-wa",
          workspaceId: "ws1",
          kind: "whatsapp",
          provider: "zernio",
          externalId: "acc1",
          status: "active",
          isDefault: true,
          integrationId: null,
          createdAt: new Date("2026-01-01"),
          updatedAt: new Date("2026-01-01"),
        },
      ],
    });
    const moduleRef = await Test.createTestingModule({
      controllers: [LoyaltyOtpController],
      providers: [LoyaltyOtpService, LoyaltyOtpLedger, ZernioClient, { provide: PrismaService, useValue: prisma }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix("api");
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0, "127.0.0.1");
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api`;
  });

  afterAll(async () => {
    for (const t of timers) clearTimeout(t);
    await app?.close();
    stub.closeAllConnections();
    await new Promise<void>((r) => stub.close(() => r()));
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  beforeEach(() => {
    seen.length = 0;
    answers.length = 0;
  });

  const post = async (body: unknown, secret: string | null = SECRET) => {
    const res = await fetch(`${base}/webhooks/loyalty/otp`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(secret ? { "x-loyalty-secret": secret } : {}) },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const good = (requestId: string, over: Record<string, unknown> = {}) => ({
    phone: "+962790000001",
    code: "731942",
    locale: "ar",
    requestId,
    ...over,
  });

  it("delivers the code through Zernio and answers ok", async () => {
    const res = await post(good("chal_http_01"));
    expect(res).toEqual({ status: 200, body: { ok: true, messageId: "zm1", replayed: false } });
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe("POST");
    expect(seen[0].url).toBe("/api/v1/inbox/conversations");
    expect(seen[0].headers.authorization).toBe("Bearer zz-test-key");
    expect(seen[0].headers["idempotency-key"]).toBe("loyalty-otp-ws1-chal_http_01");
    expect(seen[0].body).toEqual({
      accountId: "acc1",
      participantId: "962790000001",
      templateName: "kewy_otp",
      templateLanguage: "ar",
      templateParams: ["731942"],
      templateButtonParams: [{ index: 0, subType: "url", value: "731942" }],
    });
  });

  it("a retry of the same requestId is replayed without calling Zernio", async () => {
    await post(good("chal_http_02"));
    const again = await post(good("chal_http_02"));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ ok: true, replayed: true });
    expect(seen).toHaveLength(1);
  });

  it("refuses a missing or wrong secret (403) before Zernio is called", async () => {
    expect((await post(good("chal_http_03"), null)).status).toBe(403);
    expect((await post(good("chal_http_03"), "nope")).status).toBe(403);
    expect(seen).toHaveLength(0);
  });

  it("refuses a malformed body and unknown fields (400)", async () => {
    const res = await post({ ...good("chal_http_04"), phone: "0790000001", extra: 1 });
    expect(res.status).toBe(400);
    expect(String(res.body.message)).toMatch(/phone must be E\.164/);
    expect(String(res.body.message)).toMatch(/extra should not exist/);
    expect(seen).toHaveLength(0);
  });

  it("a Zernio template refusal comes back as 422 loyalty_otp.template_rejected", async () => {
    answers.push({
      status: 400,
      body: { error: "Button 0 is not a url button (INVALID_TEMPLATE_BUTTON_PARAM)", code: "INVALID_TEMPLATE_BUTTON_PARAM" },
    });
    const res = await post(good("chal_http_05"));
    expect(res).toEqual({ status: 422, body: { statusCode: 422, message: "loyalty_otp.template_rejected" } });
  });

  it("a Zernio rate limit comes back as 429 with retryAfterSec", async () => {
    answers.push({ status: 429, body: { error: "Too many requests" } });
    const res = await post(good("chal_http_06"));
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ message: "loyalty_otp.rate_limited", retryAfterSec: 60 });
  });

  it("gives up on a slow Zernio before loyalty does (502 upstream_unavailable)", async () => {
    answers.push({ status: 201, body: { messageId: "late" }, delayMs: 9_500 });
    const started = Date.now();
    const res = await post(good("chal_http_07"));
    const took = Date.now() - started;
    expect(res.status).toBe(502);
    expect(res.body.message).toBe("loyalty_otp.upstream_unavailable");
    expect(took).toBeGreaterThanOrEqual(7_500);
    expect(took).toBeLessThan(9_500);
    // The row stays open, so the late send's webhook can still claim it.
    const row = prisma.db.otpDispatch.find((r: { requestId: string }) => r.requestId === "chal_http_07");
    expect(row).toMatchObject({ status: "sending", failureCode: "loyalty_otp.upstream_unavailable" });
  }, 20_000);
});
