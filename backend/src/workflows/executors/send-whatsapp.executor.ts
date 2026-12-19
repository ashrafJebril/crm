import { Injectable, Optional } from "@nestjs/common";
import { ZernioService } from "../../integrations/zernio.service";
import { SendWhatsappConfig } from "../workflow-steps";
import { resolveVariables, RunContext } from "../workflow-variables";
import { WorkflowMessageSender } from "./workflow-message-sender";

/**
 * "Send message". Historically WhatsApp-on-Zernio only; with the parity
 * sender it goes out on the conversation's own channel (WhatsApp, Instagram,
 * Telegram, web chat…). Target: the trigger's conversation, the ticket's,
 * else (contact-only triggers) the contact's last interacted conversation.
 */
@Injectable()
export class SendWhatsappExecutor {
  constructor(
    private readonly zernio: ZernioService,
    @Optional() private readonly sender?: WorkflowMessageSender,
  ) {}

  async execute(
    workspaceId: string,
    config: SendWhatsappConfig,
    context: RunContext,
    fallbackConversationId?: string | null,
  ): Promise<{ ok: true; id: string | null }> {
    const message = resolveVariables(config.message, context);
    const conversationId = this.resolveConversationId(context) ?? fallbackConversationId ?? undefined;
    if (!conversationId) {
      throw new Error("Send message step needs a conversation: this contact has not messaged the business yet");
    }
    if (this.sender) {
      const res = await this.sender.sendText(workspaceId, conversationId, message);
      return { ok: true, id: res.id };
    }
    return this.zernio.sendInDbConversation(workspaceId, conversationId, message) as Promise<{ ok: true; id: string | null }>;
  }

  private resolveConversationId(context: RunContext): string | undefined {
    const conversation = context.trigger.conversation as { id?: string } | undefined;
    if (conversation?.id) return conversation.id;
    const ticket = context.trigger.ticket as { conversationId?: string } | undefined;
    return ticket?.conversationId ?? undefined;
  }
}
