import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { CapiService } from "./capi.service";

/**
 * Drains the Meta Conversions API outbox every minute. Rows are claimed with a
 * guarded update inside `processDue`, so overlapping ticks or several
 * instances never send one row twice; this flag only skips a tick while the
 * previous one is still running in this process.
 */
@Injectable()
export class CapiOutboxScheduler {
  private readonly log = new Logger(CapiOutboxScheduler.name);
  private running = false;

  constructor(private readonly capi: CapiService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    if (this.running || process.env.CAPI_OUTBOX_DISABLED === "1") return;
    this.running = true;
    try {
      await this.capi.processDue();
    } catch (e) {
      this.log.warn(`capi outbox tick failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
