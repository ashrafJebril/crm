import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { PrismaService } from "../prisma/prisma.service";
import type { ZernioWebhookEvent } from "./zernio.service";
import {
  hashPhone,
  LOYALTY_OTP_MATCH_WINDOW_MS,
  LOYALTY_OTP_RETENTION_MS,
} from "./loyalty-otp-config";

/** What the send path learns from the ledger before it calls Zernio. */
export type OtpBegin =
  | { kind: "send"; id: string }
  | { kind: "done"; messageId: string | null };

/**
 * How far along a status is. A later webhook never moves a row back (Meta can
 * report `failed` and later deliver the same message, so delivered and read
 * outrank failed).
 */
const RANK: Record<string, number> = {
  sending: 0,
  rejected: 0,
  sent: 1,
  failed: 2,
  delivered: 3,
  read: 4,
};

/** The statuses below `status`, for a monotonic `updateMany`. */
function lowerThan(status: string): string[] {
  const rank = RANK[status] ?? 0;
  return Object.keys(RANK).filter((s) => RANK[s] < rank);
}

/** A send that went out (Zernio answered, or a webhook claimed it): never sent again. */
function isFinished(row: { status: string; providerMessageId: string | null }): boolean {
  return !!row.providerMessageId || (row.status !== "sending" && row.status !== "rejected");
}

/**
 * Loyalty OTP: the `OtpDispatch` rows. One per code sent for the loyalty
 * platform, so a retry never sends twice and the send's own Zernio webhooks
 * stay out of the inbox (`absorb`). Holds neither the code nor the phone.
 */
@Injectable()
export class LoyaltyOtpLedger {
  private readonly log = new Logger(LoyaltyOtpLedger.name);

  constructor(private readonly prisma: PrismaService) {}

  /** The finished send for this id, if it has one (a retry replays it). */
  async finished(workspaceId: string, requestId: string): Promise<{ messageId: string | null } | null> {
    const row = await this.prisma.otpDispatch.findUnique({
      where: { workspaceId_requestId: { workspaceId, requestId } },
      select: { status: true, providerMessageId: true },
    });
    return row && isFinished(row) ? { messageId: row.providerMessageId } : null;
  }

  /**
   * Opens the row for one send, or reopens one whose earlier attempt was
   * refused or never answered (the same Idempotency-Key then makes Zernio
   * replay a send that did go out). A row that already has a message id is
   * `done`.
   */
  async begin(input: {
    workspaceId: string;
    requestId: string;
    accountId: string;
    phone: string;
    templateName: string;
  }): Promise<OtpBegin> {
    const where = { workspaceId_requestId: { workspaceId: input.workspaceId, requestId: input.requestId } };
    const existing = await this.prisma.otpDispatch.findUnique({
      where,
      select: { id: true, status: true, providerMessageId: true },
    });
    if (existing && isFinished(existing)) return { kind: "done", messageId: existing.providerMessageId };
    if (existing) {
      await this.prisma.otpDispatch.update({
        where: { id: existing.id },
        data: { status: "sending", failureCode: null },
      });
      return { kind: "send", id: existing.id };
    }
    try {
      const row = await this.prisma.otpDispatch.create({
        data: {
          workspaceId: input.workspaceId,
          requestId: input.requestId,
          accountId: input.accountId,
          phoneHash: hashPhone(input.phone),
          templateName: input.templateName,
        },
        select: { id: true },
      });
      return { kind: "send", id: row.id };
    } catch (e) {
      // Two concurrent retries of the same id: the second reads the first's row.
      if ((e as { code?: string })?.code === "P2002") {
        const row = await this.prisma.otpDispatch.findUnique({
          where,
          select: { id: true, status: true, providerMessageId: true },
        });
        if (row && isFinished(row)) return { kind: "done", messageId: row.providerMessageId };
        if (row) return { kind: "send", id: row.id };
      }
      throw e;
    }
  }

  /**
   * Zernio accepted the send. A webhook that got here first already moved the
   * row on (and set its message id), so it is left as it is.
   */
  async sent(id: string, messageId: string | null): Promise<void> {
    await this.prisma.otpDispatch.updateMany({
      where: { id, status: "sending" },
      data: { status: "sent", failureCode: null, ...(messageId ? { providerMessageId: messageId } : {}) },
    });
  }

  /**
   * The send did not go out. `definite` (Zernio refused it): the row is
   * `rejected` and no webhook can match it. Otherwise (a timeout, Zernio
   * down) it may still have gone out, so the row stays `sending` and its
   * first webhook can still claim it.
   */
  async failed(id: string, failureCode: string, definite: boolean): Promise<void> {
    await this.prisma.otpDispatch.updateMany({
      where: { id, status: "sending" },
      data: definite ? { status: "rejected", failureCode } : { failureCode },
    });
  }

  /**
   * Whether a Zernio `message.*` status event is about a loyalty code. When it
   * is, the status is recorded here and the caller must not touch the inbox
   * or campaigns with it. Matched by message id; a webhook that arrives
   * before the send's own answer (no id on the row yet) is matched by the
   * Zernio account, the phone and, when the event names it, the template.
   * Never throws: on a database error the event takes its usual path.
   */
  async absorb(type: string, payload: ZernioWebhookEvent): Promise<boolean> {
    try {
      const status = type.split(".").pop() ?? "";
      if (!(status in RANK)) return false;
      const ids = [payload.message?.id, payload.message?.platformMessageId].filter(
        (v): v is string => !!v,
      );
      const accountId = payload.account?.accountId ?? payload.account?.id;
      if (ids.length === 0 || !accountId) return false;

      const known = await this.prisma.otpDispatch.findFirst({
        where: { accountId, providerMessageId: { in: ids } },
        select: { id: true },
      });
      if (known) {
        await this.advance(known.id, status);
        return true;
      }

      if (payload.message?.direction && payload.message.direction !== "outgoing") return false;
      const participantId = payload.conversation?.participantId;
      if (!participantId) return false;
      const templateName = payload.message?.metadata?.templateName;
      const pending = await this.prisma.otpDispatch.findFirst({
        where: {
          accountId,
          phoneHash: hashPhone(participantId),
          status: "sending",
          providerMessageId: null,
          createdAt: { gte: new Date(Date.now() - LOYALTY_OTP_MATCH_WINDOW_MS) },
          ...(templateName ? { templateName } : {}),
        },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (!pending) return false;
      await this.prisma.otpDispatch.updateMany({
        where: { id: pending.id, providerMessageId: null },
        data: { providerMessageId: payload.message?.id ?? ids[0] },
      });
      await this.advance(pending.id, status);
      return true;
    } catch (e) {
      this.log.warn(`loyalty OTP webhook match failed for ${type}: ${(e as Error).message}`);
      return false;
    }
  }

  private async advance(id: string, status: string): Promise<void> {
    await this.prisma.otpDispatch.updateMany({
      where: { id, status: { in: lowerThan(status) } },
      data: { status, ...(status === "failed" ? { failureCode: "delivery_failed" } : {}) },
    });
  }

  /** Daily: rows past retention go (they only exist to match webhooks). */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async prune(now: number = Date.now()): Promise<number> {
    try {
      const res = await this.prisma.otpDispatch.deleteMany({
        where: { createdAt: { lt: new Date(now - LOYALTY_OTP_RETENTION_MS) } },
      });
      return res.count;
    } catch (e) {
      this.log.warn(`loyalty OTP prune failed: ${(e as Error).message}`);
      return 0;
    }
  }
}
