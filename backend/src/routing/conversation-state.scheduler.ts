import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { ConversationStateService } from "./conversation-state.service";

/**
 * respond.io parity: the minute sweeps of the conversation state machine.
 * Both are claim-safe (every transition is a conditional write in
 * ConversationStateService), so overlapping ticks or several instances never
 * apply a transition twice. A tick still running when the next fires is
 * skipped on this instance.
 */
@Injectable()
export class ConversationStateScheduler {
  private readonly log = new Logger(ConversationStateScheduler.name);
  private running = false;

  constructor(private readonly state: ConversationStateService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<{ unsnoozed: number; closed: number } | null> {
    if (this.running) return null;
    this.running = true;
    try {
      const now = new Date();
      let unsnoozed = 0;
      let closed = 0;
      try {
        unsnoozed = await this.state.sweepSnoozes(now);
      } catch (e) {
        this.log.warn(`unsnooze sweep failed: ${(e as Error).message}`);
      }
      try {
        closed = await this.state.sweepAutoClose(now);
      } catch (e) {
        this.log.warn(`auto-close sweep failed: ${(e as Error).message}`);
      }
      return { unsnoozed, closed };
    } finally {
      this.running = false;
    }
  }
}
