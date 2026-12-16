import { ForbiddenException, HttpException, Injectable, Logger } from "@nestjs/common";
import * as crypto from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";
import { defaultZernioWhatsappAccountId } from "../channels/default-channel";
import { ZernioClient } from "./zernio.client";
import type { SamemhaConfirmDto, SamemhaOrderDto } from "./samemha-order.dto";
import {
  type SamemhaReplyAction,
  maskPhone,
  samemhaConfirmConfig,
  samemhaOrderConfig,
  samemhaReplyAction,
  templateParam,
} from "./samemha-order.config";

/** How long the shop gets to match a customer's answer to an order. */
const SHOP_REPLY_TIMEOUT_MS = 8_000;

/** The shop's answer to POST /webhooks/crm/order-reply. */
type ShopReply =
  | { matched: false }
  | { matched: true; orderNumber: string; customerName: string; link: string; already: boolean };

/** A customer's answer the CRM took care of: what to tell them back. */
export type SamemhaCustomerReply = { action: SamemhaReplyAction; reply: string };

const STAFF_ANSWER: Record<SamemhaReplyAction, string> = {
  confirm: "أكد الطلب ✅",
  change: "طلب تعديل ✏️",
};

function customerReplyText(action: SamemhaReplyAction, orderNumber: string, already: boolean): string {
  if (action === "confirm") {
    return already
      ? `طلبك رقم ${orderNumber} مؤكد ✅ وشغالين عليه.`
      : `تم تأكيد طلبك رقم ${orderNumber} ✅\nرح نبلّش بتجهيزه وطباعته، وبنتواصل معك عند التوصيل. شكراً لثقتك 🤍`;
  }
  return `وصلنا طلبك لتعديل الطلب رقم ${orderNumber} ✏️\nاكتب لنا هون شو بدك تعدّل (المقاس، اللون أو العنوان)، وفريقنا رح يرد عليك بأقرب وقت.`;
}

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

  /**
   * Asks one customer to confirm their order: the confirmation template to
   * dto.phone, once per order (the Idempotency-Key replays a retry).
   *
   * Errors: 503 `samemha_order.not_configured`, 409
   * `samemha_order.not_connected`, 502 `samemha_order.failed`.
   */
  async requestConfirmation(dto: SamemhaConfirmDto): Promise<{ ok: true; messageId: string | null }> {
    const cfg = samemhaConfirmConfig();
    if (!cfg) throw new HttpException({ statusCode: 503, message: "samemha_order.not_configured" }, 503);

    const accountId = await defaultZernioWhatsappAccountId(this.prisma, cfg.workspaceId);
    if (!accountId) throw new HttpException({ statusCode: 409, message: "samemha_order.not_connected" }, 409);

    try {
      const res = await this.zernio.sendTemplateToPhone({
        accountId,
        phone: dto.phone,
        templateName: cfg.confirmTemplate,
        templateLanguage: cfg.confirmLanguage,
        templateParams: [
          templateParam(dto.customerName, 100),
          templateParam(dto.orderNumber, 64),
          templateParam(dto.items, 700),
          templateParam(dto.subtotal, 40),
          templateParam(dto.shipping, 40),
          templateParam(dto.total, 40),
          templateParam(dto.address, 300),
        ],
        idempotencyKey: `samemha-confirm-${cfg.workspaceId}-${dto.orderNumber}`,
      });
      return { ok: true, messageId: res.messageId };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      this.log.warn(`samemha confirmation ${dto.orderNumber} to ${maskPhone(dto.phone)} not sent: ${error}`);
      throw new HttpException({ statusCode: 502, message: "samemha_order.failed", error }, 502);
    }
  }

  /**
   * A customer's inbound WhatsApp message, if it answers an order
   * confirmation request ("تأكيد الطلب" / "تعديل الطلب"): the shop records
   * it on the order, the staff get the reply template (only for a new
   * answer), and the result says what to tell the customer. Null when the
   * message is not such an answer, or the shop has no order waiting for it:
   * then it is an ordinary message. Never throws.
   */
  async onCustomerReply(input: {
    workspaceId: string;
    channel: string;
    phone: string | null;
    text: string;
    messageId: string | null;
  }): Promise<SamemhaCustomerReply | null> {
    try {
      const cfg = samemhaConfirmConfig();
      if (!cfg?.shopReplyUrl || !cfg.secret) return null;
      if (input.workspaceId !== cfg.workspaceId || input.channel !== "whatsapp" || !input.phone) return null;
      const action = samemhaReplyAction(input.text);
      if (!action) return null;

      const shop = await this.askShop(cfg.shopReplyUrl, cfg.secret, input.phone, action);
      if (!shop?.matched) return null;

      if (!shop.already) {
        await this.alertStaff(cfg, shop, action, input.messageId);
      }
      return { action, reply: customerReplyText(action, shop.orderNumber, shop.already) };
    } catch (e) {
      this.log.warn(`samemha customer reply not handled: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  private async askShop(
    url: string,
    secret: string,
    phone: string,
    action: SamemhaReplyAction,
  ): Promise<ShopReply | null> {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-samemha-secret": secret },
        body: JSON.stringify({ phone, action }),
        signal: AbortSignal.timeout(SHOP_REPLY_TIMEOUT_MS),
      });
      if (!res.ok) {
        this.log.warn(`samemha shop refused the ${action} of ${maskPhone(phone)}: ${res.status}`);
        return null;
      }
      return (await res.json()) as ShopReply;
    } catch (e) {
      this.log.warn(`samemha shop unreachable for ${maskPhone(phone)}: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  private async alertStaff(
    cfg: NonNullable<ReturnType<typeof samemhaConfirmConfig>>,
    shop: Extract<ShopReply, { matched: true }>,
    action: SamemhaReplyAction,
    messageId: string | null,
  ): Promise<void> {
    if (cfg.staffPhones.length === 0) return;
    const accountId = await defaultZernioWhatsappAccountId(this.prisma, cfg.workspaceId);
    if (!accountId) return;
    const templateParams = [
      templateParam(shop.orderNumber, 64),
      templateParam(shop.customerName, 100),
      templateParam(STAFF_ANSWER[action], 40),
      templateParam(shop.link, 500),
    ];
    // One alert per customer message: a redelivered webhook replays, a later
    // change of mind (confirm, change, confirm) alerts again.
    const turn = messageId ?? `${action}-${Date.now()}`;
    await Promise.all(
      cfg.staffPhones.map(async (phone) => {
        try {
          await this.zernio.sendTemplateToPhone({
            accountId,
            phone,
            templateName: cfg.replyTemplate,
            templateLanguage: cfg.replyLanguage,
            templateParams,
            idempotencyKey: `samemha-reply-${cfg.workspaceId}-${shop.orderNumber}-${turn}-${phone.replace(/\D/g, "")}`,
          });
        } catch (e) {
          this.log.warn(
            `samemha ${action} alert ${shop.orderNumber} to ${maskPhone(phone)} not sent: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }),
    );
  }
}
