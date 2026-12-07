import "reflect-metadata";
import { ForbiddenException, HttpException, Logger } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { makeFakePrisma } from "../channels/test-prisma";
import { LoyaltyOtpLedger } from "./loyalty-otp-ledger";
import { LoyaltyOtpService, classifyZernioFailure } from "./loyalty-otp.service";
import { LoyaltyOtpSendDto } from "./loyalty-otp.dto";
import { hashPhone, loyaltyOtpConfig } from "./loyalty-otp-config";
import { ZernioRateLimitError } from "./zernio.client";

const ENV_KEYS = [
  "LOYALTY_OTP_SECRET",
  "LOYALTY_OTP_WORKSPACE_ID",
  "LOYALTY_OTP_TEMPLATE",
  "LOYALTY_OTP_LANG_AR",
  "LOYALTY_OTP_LANG_EN",
  "LOYALTY_OTP_BUTTON",
  "LOYALTY_OTP_MAX_PER_HOUR",
  "LOYALTY_OTP_MAX_PER_PHONE_PER_HOUR",
];
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  jest.restoreAllMocks();
});

const zernioChannel = {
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
};

const CODE = "731942";
const PHONE = "+962790000001";

function build(seed: Parameters<typeof makeFakePrisma>[0] = { channel: [zernioChannel] }) {
  const prisma = makeFakePrisma(seed);
  const zernio = { sendOtpTemplate: jest.fn(async () => ({ messageId: "zm1" })) };
  const ledger = new LoyaltyOtpLedger(prisma);
  const svc = new LoyaltyOtpService(prisma, zernio as never, ledger);
  return { prisma, zernio, svc };
}

const dto = (over: Partial<LoyaltyOtpSendDto> = {}): LoyaltyOtpSendDto => ({
  phone: PHONE,
  code: CODE,
  locale: "ar",
  requestId: "chal_0001",
  ...over,
});

async function errorOf(p: Promise<unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const e = await p.then(
    () => {
      throw new Error("expected a rejection");
    },
    (err) => err,
  );
  expect(e).toBeInstanceOf(HttpException);
  return { status: (e as HttpException).getStatus(), body: (e as HttpException).getResponse() as Record<string, unknown> };
}

describe("loyaltyOtpConfig", () => {
  it("is null until the workspace is set, then fills the defaults", () => {
    expect(loyaltyOtpConfig({})).toBeNull();
    expect(loyaltyOtpConfig({ LOYALTY_OTP_WORKSPACE_ID: "ws1" })).toEqual({
      workspaceId: "ws1",
      templateName: "kewy_otp",
      languages: { ar: "ar", en: "en" },
      buttonSubType: "url",
      maxPerHour: 1000,
      maxPerPhonePerHour: 5,
    });
  });

  it("reads every setting, and ignores caps that are not positive integers", () => {
    const cfg = loyaltyOtpConfig({
      LOYALTY_OTP_WORKSPACE_ID: "ws1",
      LOYALTY_OTP_TEMPLATE: "otp_ar",
      LOYALTY_OTP_LANG_AR: "ar",
      LOYALTY_OTP_LANG_EN: "ar",
      LOYALTY_OTP_BUTTON: "none",
      LOYALTY_OTP_MAX_PER_HOUR: "-3",
      LOYALTY_OTP_MAX_PER_PHONE_PER_HOUR: "2",
    });
    expect(cfg).toMatchObject({
      templateName: "otp_ar",
      languages: { ar: "ar", en: "ar" },
      buttonSubType: null,
      maxPerHour: 1000,
      maxPerPhonePerHour: 2,
    });
    expect(loyaltyOtpConfig({ LOYALTY_OTP_WORKSPACE_ID: "ws1", LOYALTY_OTP_BUTTON: "COPY_CODE" })?.buttonSubType).toBe(
      "copy_code",
    );
  });

  it("hashes a phone by its digits, with or without the +", () => {
    expect(hashPhone("+962 79 000 0001")).toBe(hashPhone("962790000001"));
    expect(hashPhone("+962790000001")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("LoyaltyOtpSendDto", () => {
  const errorsOf = async (body: Record<string, unknown>) =>
    (await validate(plainToInstance(LoyaltyOtpSendDto, body))).map((e) => e.property).sort();

  it("accepts a well-formed request", async () => {
    expect(await errorsOf({ ...dto() })).toEqual([]);
  });

  it("refuses a local phone, a non-numeric code, an unknown locale and a short id", async () => {
    expect(
      await errorsOf({ phone: "0790000001", code: "12ab56", locale: "fr", requestId: "short" }),
    ).toEqual(["code", "locale", "phone", "requestId"]);
  });
});

describe("LoyaltyOtpService.verifySecret", () => {
  it("is 403 while the secret is unset, wrong or of another length", () => {
    const { svc } = build();
    expect(() => svc.verifySecret("x")).toThrow(ForbiddenException);
    process.env.LOYALTY_OTP_SECRET = "s3cret-value";
    expect(() => svc.verifySecret("s3cret-valuf")).toThrow(ForbiddenException);
    expect(() => svc.verifySecret("s3cret")).toThrow(ForbiddenException);
    expect(() => svc.verifySecret(undefined)).toThrow(ForbiddenException);
    expect(() => svc.verifySecret("s3cret-value")).not.toThrow();
  });
});

describe("LoyaltyOtpService.send", () => {
  beforeEach(() => {
    process.env.LOYALTY_OTP_WORKSPACE_ID = "ws1";
  });

  it("sends the code as the AUTHENTICATION template from the workspace's Zernio number", async () => {
    const { svc, zernio, prisma } = build();
    const res = await svc.send(dto());
    expect(res).toEqual({ ok: true, messageId: "zm1", replayed: false });
    expect(zernio.sendOtpTemplate).toHaveBeenCalledWith({
      accountId: "acc1",
      phoneDigits: "962790000001",
      templateName: "kewy_otp",
      templateLanguage: "ar",
      code: CODE,
      buttonSubType: "url",
      idempotencyKey: "loyalty-otp-ws1-chal_0001",
      timeoutMs: 8000,
    });
    // The ledger row: sent, with Zernio's id. Neither the code nor the phone is kept.
    expect(prisma.db.otpDispatch).toHaveLength(1);
    const row = prisma.db.otpDispatch[0];
    expect(row).toMatchObject({
      workspaceId: "ws1",
      requestId: "chal_0001",
      accountId: "acc1",
      phoneHash: hashPhone(PHONE),
      templateName: "kewy_otp",
      status: "sent",
      providerMessageId: "zm1",
    });
    expect(Object.values(row)).not.toContain(CODE);
    expect(Object.values(row)).not.toContain(PHONE);
    // A delivery is not a conversation.
    expect(prisma.db.contact).toHaveLength(0);
    expect(prisma.db.conversation).toHaveLength(0);
    expect(prisma.db.message).toHaveLength(0);
  });

  it("sends the English locale in the configured English language", async () => {
    process.env.LOYALTY_OTP_LANG_EN = "en_US";
    const { svc, zernio } = build();
    await svc.send(dto({ locale: "en" }));
    expect(zernio.sendOtpTemplate).toHaveBeenCalledWith(expect.objectContaining({ templateLanguage: "en_US" }));
  });

  it("replays a retry of the same requestId without a second message", async () => {
    const { svc, zernio } = build();
    await svc.send(dto());
    const again = await svc.send(dto());
    expect(again).toEqual({ ok: true, messageId: "zm1", replayed: true });
    expect(zernio.sendOtpTemplate).toHaveBeenCalledTimes(1);
  });

  it("is 503 not_configured while the workspace is unset", async () => {
    delete process.env.LOYALTY_OTP_WORKSPACE_ID;
    const { svc, zernio } = build();
    const e = await errorOf(svc.send(dto()));
    expect(e).toEqual({ status: 503, body: { statusCode: 503, message: "loyalty_otp.not_configured" } });
    expect(zernio.sendOtpTemplate).not.toHaveBeenCalled();
  });

  it("is 409 not_connected when the workspace has no connected Zernio WhatsApp number", async () => {
    const { svc, zernio, prisma } = build({ channel: [{ ...zernioChannel, status: "disconnected" }] });
    const e = await errorOf(svc.send(dto()));
    expect(e.status).toBe(409);
    expect(e.body.message).toBe("loyalty_otp.not_connected");
    expect(zernio.sendOtpTemplate).not.toHaveBeenCalled();
    expect(prisma.db.otpDispatch).toHaveLength(0);
  });

  it("caps codes to one phone per hour (429 with retryAfterSec)", async () => {
    process.env.LOYALTY_OTP_MAX_PER_PHONE_PER_HOUR = "2";
    const { svc, zernio } = build();
    await svc.send(dto({ requestId: "chal_0001" }));
    await svc.send(dto({ requestId: "chal_0002" }));
    const e = await errorOf(svc.send(dto({ requestId: "chal_0003" })));
    expect(e.status).toBe(429);
    expect(e.body).toMatchObject({ message: "loyalty_otp.rate_limited" });
    expect(e.body.retryAfterSec).toBeGreaterThan(0);
    // Another phone is not held back by that one.
    await svc.send(dto({ requestId: "chal_0004", phone: "+962790000002" }));
    expect(zernio.sendOtpTemplate).toHaveBeenCalledTimes(3);
  });

  it("a template refusal is 422 template_rejected, the row rejected, and a retry sends again", async () => {
    const { svc, zernio, prisma } = build();
    zernio.sendOtpTemplate.mockRejectedValueOnce(
      new HttpException("Template kewy_otp (ar) is not approved", 400),
    );
    const e = await errorOf(svc.send(dto()));
    expect(e).toEqual({ status: 422, body: { statusCode: 422, message: "loyalty_otp.template_rejected" } });
    expect(prisma.db.otpDispatch[0]).toMatchObject({ status: "rejected", failureCode: "loyalty_otp.template_rejected" });

    const ok = await svc.send(dto());
    expect(ok).toEqual({ ok: true, messageId: "zm1", replayed: false });
    expect(zernio.sendOtpTemplate).toHaveBeenCalledTimes(2);
    expect(prisma.db.otpDispatch).toHaveLength(1);
    expect(prisma.db.otpDispatch[0]).toMatchObject({ status: "sent", failureCode: null });
  });

  it("a Zernio timeout is 502 upstream_unavailable and the row stays open for its webhook", async () => {
    const { svc, zernio, prisma } = build();
    zernio.sendOtpTemplate.mockRejectedValueOnce(new HttpException("Zernio API timed out", 504));
    const e = await errorOf(svc.send(dto()));
    expect(e.status).toBe(502);
    expect(e.body.message).toBe("loyalty_otp.upstream_unavailable");
    expect(prisma.db.otpDispatch[0]).toMatchObject({
      status: "sending",
      failureCode: "loyalty_otp.upstream_unavailable",
    });
  });

  it("passes Zernio's rate limit on as 429 with its Retry-After", async () => {
    const { svc, zernio } = build();
    zernio.sendOtpTemplate.mockRejectedValueOnce(new ZernioRateLimitError("Too many requests", 7_000));
    const e = await errorOf(svc.send(dto()));
    expect(e).toEqual({
      status: 429,
      body: { statusCode: 429, message: "loyalty_otp.rate_limited", retryAfterSec: 7 },
    });
  });

  it("never logs the code or the phone", async () => {
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const { svc, zernio } = build();
    zernio.sendOtpTemplate.mockRejectedValueOnce(new HttpException("Template refused", 400));
    await svc.send(dto()).catch(() => undefined);
    const logged = warn.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).toContain("chal_0001");
    expect(logged).not.toContain(CODE);
    expect(logged).not.toContain("790000001");
  });
});

describe("classifyZernioFailure", () => {
  it("maps Zernio's answers to stable keys, and only definite refusals as definite", () => {
    expect(classifyZernioFailure(new HttpException("Your WhatsApp connection was removed by Meta. Reconnect WhatsApp", 400))).toMatchObject({
      key: "loyalty_otp.not_connected",
      status: 409,
      definite: true,
    });
    expect(classifyZernioFailure(new HttpException("INVALID_TEMPLATE_BUTTON_PARAM", 400))).toMatchObject({
      key: "loyalty_otp.template_rejected",
      definite: true,
    });
    expect(classifyZernioFailure(new HttpException("Recipient opted out", 409))).toMatchObject({
      key: "loyalty_otp.refused",
      status: 422,
      definite: true,
    });
    expect(classifyZernioFailure(new HttpException("Zernio API unreachable", 502))).toMatchObject({
      key: "loyalty_otp.upstream_unavailable",
      definite: false,
    });
    expect(classifyZernioFailure(new Error("socket hang up"))).toMatchObject({
      key: "loyalty_otp.upstream_unavailable",
      definite: false,
    });
    expect(classifyZernioFailure(new ZernioRateLimitError("slow down", null))).toMatchObject({
      key: "loyalty_otp.rate_limited",
      retryAfterSec: 60,
    });
  });
});
