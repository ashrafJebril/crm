import { ForbiddenException, HttpException, Injectable, Logger } from "@nestjs/common";
import * as crypto from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";
import { defaultZernioWhatsappAccountId } from "../channels/default-channel";
import { SlidingWindowLimiter } from "../common/rate-limit";
import { ZernioClient, ZernioRateLimitError } from "./zernio.client";
import { LoyaltyOtpLedger } from "./loyalty-otp-ledger";
import type { LoyaltyOtpSendDto } from "./loyalty-otp.dto";
import {
  hashPhone,
  loyaltyOtpConfig,
  LOYALTY_OTP_SEND_TIMEOUT_MS,
  phoneDigits,
  type LoyaltyOtpConfig,
} from "./loyalty-otp-config";

/**
 * Stable error keys (the `message` of the error body), for the loyalty
 * platform to map without reading wording:
 * - 503 `loyalty_otp.not_configured`: LOYALTY_OTP_WORKSPACE_ID unset.
 * - 409 `loyalty_otp.not_connected`: the workspace has no connected Zernio
 *   WhatsApp number (or Meta removed it).
 * - 429 `loyalty_otp.rate_limited`: a cap here or Zernio's; `retryAfterSec`.
 * - 422 `loyalty_otp.template_rejected`: Zernio refused the template or its
 *   values (not approved, wrong name or language, button mismatch).
 * - 422 `loyalty_otp.refused`: Zernio refused the send for another reason.
 * - 502 `loyalty_otp.upstream_unavailable`: Zernio did not answer in time or
 *   failed; the code may still arrive, and a retry with the same requestId
 *   never sends a second one.
 */
export type LoyaltyOtpErrorKey =
  | "loyalty_otp.not_configured"
  | "loyalty_otp.not_connected"
  | "loyalty_otp.rate_limited"
  | "loyalty_otp.template_rejected"
  | "loyalty_otp.refused"
  | "loyalty_otp.upstream_unavailable";

function otpError(status: number, key: LoyaltyOtpErrorKey, extra: Record<string, unknown> = {}): HttpException {
  return new HttpException({ statusCode: status, message: key, ...extra }, status);
}

/** A Zernio failure as our key, and whether it surely sent nothing. */
export function classifyZernioFailure(e: unknown): {
  key: LoyaltyOtpErrorKey;
  status: number;
  definite: boolean;
  retryAfterSec?: number;
} {
  if (e instanceof ZernioRateLimitError) {
    const retryAfterSec = e.retryAfterMs != null ? Math.max(1, Math.ceil(e.retryAfterMs / 1000)) : 60;
    return { key: "loyalty_otp.rate_limited", status: 429, definite: true, retryAfterSec };
  }
  const status = e instanceof HttpException ? e.getStatus() : 0;
  const message = e instanceof Error ? e.message : "";
  if (status >= 400 && status < 500) {
    if (/whatsapp connection was removed|reconnect whatsapp/i.test(message)) {
      return { key: "loyalty_otp.not_connected", status: 409, definite: true };
    }
    if (/template/i.test(message)) {
      return { key: "loyalty_otp.template_rejected", status: 422, definite: true };
    }
    return { key: "loyalty_otp.refused", status: 422, definite: true };
  }
  return { key: "loyalty_otp.upstream_unavailable", status: 502, definite: false };
}

/**
 * Loyalty OTP (see loyalty-otp-config.ts): delivers one sign-up code from the
 * loyalty platform as a WhatsApp AUTHENTICATION template. Loyalty makes,
 * keeps and checks the code; nothing here stores it or logs it, and the send
 * never becomes an inbox conversation (LoyaltyOtpLedger.absorb).
 */
@Injectable()
export class LoyaltyOtpService {
  private readonly log = new Logger(LoyaltyOtpService.name);
  private readonly limiters = new Map<string, SlidingWindowLimiter>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly zernio: ZernioClient,
    private readonly ledger: LoyaltyOtpLedger,
  ) {}

  /** Constant-time compare of LOYALTY_OTP_SECRET (403 when unset or wrong). */
  verifySecret(provided: string | undefined): void {
    const expected = process.env.LOYALTY_OTP_SECRET;
    if (!expected) {
      throw new ForbiddenException("Loyalty OTP receiver not configured (LOYALTY_OTP_SECRET unset)");
    }
    const a = Buffer.from(provided ?? "");
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new ForbiddenException("Invalid loyalty secret");
    }
  }

  async send(dto: LoyaltyOtpSendDto): Promise<{ ok: true; messageId: string | null; replayed: boolean }> {
    const cfg = loyaltyOtpConfig();
    if (!cfg) throw otpError(503, "loyalty_otp.not_configured");

    // A retry of a code that already went out is answered from the ledger,
    // before any cap, and never reaches Zernio.
    const done = await this.ledger.finished(cfg.workspaceId, dto.requestId);
    if (done) return { ok: true, messageId: done.messageId, replayed: true };

    this.checkCaps(cfg, dto.phone);

    const accountId = await defaultZernioWhatsappAccountId(this.prisma, cfg.workspaceId);
    if (!accountId) throw otpError(409, "loyalty_otp.not_connected");

    const begun = await this.ledger.begin({
      workspaceId: cfg.workspaceId,
      requestId: dto.requestId,
      accountId,
      phone: dto.phone,
      templateName: cfg.templateName,
    });
    if (begun.kind === "done") return { ok: true, messageId: begun.messageId, replayed: true };

    try {
      const res = await this.zernio.sendOtpTemplate({
        accountId,
        phoneDigits: phoneDigits(dto.phone),
        templateName: cfg.templateName,
        templateLanguage: cfg.languages[dto.locale],
        code: dto.code,
        buttonSubType: cfg.buttonSubType,
        idempotencyKey: `loyalty-otp-${cfg.workspaceId}-${dto.requestId}`,
        timeoutMs: LOYALTY_OTP_SEND_TIMEOUT_MS,
      });
      await this.ledger.sent(begun.id, res.messageId);
      return { ok: true, messageId: res.messageId, replayed: false };
    } catch (e) {
      const failure = classifyZernioFailure(e);
      await this.ledger.failed(begun.id, failure.key, failure.definite);
      this.log.warn(`loyalty OTP ${dto.requestId} not sent: ${failure.key}`);
      throw otpError(
        failure.status,
        failure.key,
        failure.retryAfterSec != null ? { retryAfterSec: failure.retryAfterSec } : {},
      );
    }
  }

  /** Caps on top of loyalty's own: all codes, and codes to one phone, per hour. */
  private checkCaps(cfg: LoyaltyOtpConfig, phone: string): void {
    const checks: Array<[string, number, string]> = [
      ["all", cfg.maxPerHour, "all"],
      ["phone", cfg.maxPerPhonePerHour, hashPhone(phone)],
    ];
    for (const [name, limit, key] of checks) {
      const result = this.limiter(name, limit).hit(key);
      if (!result.ok) {
        throw otpError(429, "loyalty_otp.rate_limited", { retryAfterSec: result.retryAfterSec });
      }
    }
  }

  private limiter(name: string, limit: number): SlidingWindowLimiter {
    const id = `${name}:${limit}`;
    let l = this.limiters.get(id);
    if (!l) {
      l = new SlidingWindowLimiter({ limit, windowMs: 60 * 60_000 });
      this.limiters.set(id, l);
    }
    return l;
  }
}
