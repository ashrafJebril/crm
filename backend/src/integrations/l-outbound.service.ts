import { Injectable, Logger, Optional } from "@nestjs/common";
import { UsageService } from "../billing/usage.service";
import { PrismaService } from "../prisma/prisma.service";
import { RealtimeService } from "../realtime/realtime.service";
import { LAgentService } from "./l-agent.service";

/**
 * The CRM half of the round trip: a human's reply going back to the l agent.
 *
 * l already pushes agent turns here (see l-webhooks.service). This is the
 * return leg — without it a reply typed in the inbox reaches nobody, and the
 * person waiting in the l chat never hears back.
 *
 * Delivery runs off the response path on purpose. The reply is already
 * persisted by the time we are called, and the l side runs a model turn that
 * takes seconds; blocking the inbox's POST on that would stall the UI for
 * every message. The answer is written when it arrives and the inbox is
 * nudged over the realtime channel, the same way an inbound webhook does it.
 */
@Injectable()
export class LOutboundService {
  private readonly logger = new Logger(LOutboundService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly agent: LAgentService,
    @Optional() private readonly usage?: UsageService,
  ) {}

  /**
   * Schedules delivery and returns immediately. Never throws: a failure here
   * must not turn a saved reply into a failed request.
   */
  queueReply(workspaceId: string, conversationId: string, body: string): void {
    void this.forwardReply(workspaceId, conversationId, body).catch((err) => {
      this.logger.error(
        `Unhandled failure forwarding reply for conversation ${conversationId}`,
        err instanceof Error ? err.stack : String(err),
      );
    });
  }

  async forwardReply(
    workspaceId: string,
    conversationId: string,
    body: string,
  ): Promise<void> {
    if (!this.agent.enabled) return;

    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, workspaceId },
      select: { id: true, channel: true, lConversationId: true },
    });
    // Only conversations that came from l have somewhere to go back to.
    if (!conversation?.lConversationId) return;

    const result = await this.agent.ask(workspaceId, {
      externalId: conversation.id,
      message: body,
      // The whole point: continue the chat the person is already in rather
      // than opening a second, parallel one.
      sessionId: conversation.lConversationId,
    });
    if (!result) return;

    const now = new Date();
    const t = `${String(now.getHours()).padStart(2, "0")}:${String(
      now.getMinutes(),
    ).padStart(2, "0")}`;

    const msg = await this.prisma.message.create({
      data: {
        conversationId: conversation.id,
        workspaceId,
        from: "ai",
        t,
        body: result.answer,
        attach: result.imageUrl ?? null,
        lMessageId: result.lMessageId,
      },
    });
    await this.prisma.conversation.update({
      where: { id: conversation.id },
      data: { preview: result.answer.slice(0, 140), lastAt: "now", lastFrom: "ai" },
    });
    // SP-28: meter the AI reply (once per message; never fails the reply).
    await this.usage?.record(workspaceId, { meter: "ai_reply", sourceKind: "message", sourceId: msg.id });

    // The inbox is already rendered by the time this lands, so it has to be
    // told; otherwise the answer sits in the database unseen until a refresh.
    this.realtime.emitToWorkspace(workspaceId, "inbox.activity", {
      channel: conversation.channel,
      conversationId: conversation.id,
    });
  }
}
