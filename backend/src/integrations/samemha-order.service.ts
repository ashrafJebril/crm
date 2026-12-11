import { ForbiddenException, HttpException, Injectable, Logger } from "@nestjs/common";
import * as crypto from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";
import { defaultZernioWhatsappAccountId } from "../channels/default-channel";
import { ZernioClient } from "./zernio.client";
import type { SamemhaOrderDto } from "./samemha-order.dto";
import { maskPhone, samemhaOrderConfig, templateParam } from "./samemha-order.config";

export type SamemhaOrderResult = { phone: string; ok: boolean; messageId?: string | null; error?: string };

/**
 * Samemha order alerts (see samemha-order.config.ts): one approved UTILITY
 * template per configured staff phone. Each phone is sent on its own, so one
 * bad number never blocks the other. The Zernio `Idempotency-Key` (order
 * number + phone) makes a retry of the same order replay, not resend.
 *
 * Errors (the `message` of the error body):
 * - 503 `samemha_order.not_configured`: no workspace or no phones set.
 * - 409 `samemha_order.not_connected`: the workspace has no connected Zernio
 *   WhatsApp number.
 * - 502 `samemha_order.failed`: no phone got the message; `results` says why.
 */
@Injectable()
export class SamemhaOrderService {
  private readonly log = new Logger(SamemhaOrderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly zernio: ZernioClient,
  ) {}

  /** Constant-time compare of SAMEMHA_ORDER_SECRET (403 when unset or wrong). */
  verifySecret(provided: string | undefined): void {
    const expected = process.env.SAMEMHA_ORDER_SECRET;
    if (!expected) {
      throw new ForbiddenException("Samemha order receiver not configured (SAMEMHA_ORDER_SECRET unset)");
    }
    const a = Buffer.from(provided ?? "");
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new ForbiddenException("Invalid samemha secret");
    }
  }

  async notify(dto: SamemhaOrderDto): Promise<{ ok: true; results: SamemhaOrderResult[] }> {
    const cfg = samemhaOrderConfig();
    if (!cfg) throw new HttpException({ statusCode: 503, message: "samemha_order.not_configured" }, 503);

    const accountId = await defaultZernioWhatsappAccountId(this.prisma, cfg.workspaceId);
    if (!accountId) throw new HttpException({ statusCode: 409, message: "samemha_order.not_connected" }, 409);

    const templateParams = [
      templateParam(dto.orderNumber, 64),
      templateParam(dto.customerName, 100),
      templateParam(dto.summary, 300),
      templateParam(dto.link, 500),
    ];

    const results = await Promise.all(
      cfg.phones.map(async (phone): Promise<SamemhaOrderResult> => {
        try {
          const res = await this.zernio.sendTemplateToPhone({
            accountId,
            phone,
            templateName: cfg.templateName,
            templateLanguage: cfg.language,
            templateParams,
            idempotencyKey: `samemha-order-${cfg.workspaceId}-${dto.orderNumber}-${phone.replace(/\D/g, "")}`,
          });
          return { phone: maskPhone(phone), ok: true, messageId: res.messageId };
        } catch (e) {
          const error = e instanceof Error ? e.message : String(e);
          this.log.warn(`samemha order ${dto.orderNumber} to ${maskPhone(phone)} not sent: ${error}`);
          return { phone: maskPhone(phone), ok: false, error };
        }
      }),
    );

    if (!results.some((r) => r.ok)) {
      throw new HttpException({ statusCode: 502, message: "samemha_order.failed", results }, 502);
    }
    return { ok: true, results };
  }
}
