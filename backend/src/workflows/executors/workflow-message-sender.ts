import { Injectable, Optional } from "@nestjs/common";
import { ChannelResolver } from "../../channels/channel-resolver.service";
import { ChannelTransportRegistry } from "../../channels/channel-transport";
import { deliverViaTransport, DeliverableConversation } from "../../channels/deliver-via-transport";
import { FacebookService } from "../../integrations/facebook.service";
import { InstagramService } from "../../integrations/instagram.service";
import { WhatsAppService } from "../../integrations/whatsapp.service";
import { ZernioService } from "../../integrations/zernio.service";
import { PrismaService } from "../../prisma/prisma.service";
import { RealtimeService } from "../../realtime/realtime.service";

/**
 * respond.io parity: sends a workflow text message through the
 * conversation's OWN channel (SP-19 R9 — never another number), picking the
 * transport the inbox uses for it:
 *  - Zernio channels (WhatsApp / Instagram / Messenger on Zernio) → Zernio;
 *  - Meta WhatsApp → WhatsAppService.sendInConversation;
 *  - Meta Instagram → InstagramService.sendInConversation (automated);
 *  - Meta Messenger → FacebookService.sendDirectMessage to the contact's PSID (automated);
 *  - Telegram / web chat (ChannelTransport registry) → deliverViaTransport
 *    (written as an automated message: it never takes an AI thread over).
 * Meta refuses automated Messenger/Instagram sends outside the 24h window;
 * that error (like any send error) is a step failure (failure lane / run failed).
 */
@Injectable()
export class WorkflowMessageSender {
  constructor(
    private readonly prisma: PrismaService,
    private readonly zernio: ZernioService,
    @Optional() private readonly channels?: ChannelResolver,
    @Optional() private readonly whatsapp?: WhatsAppService,
    @Optional() private readonly instagram?: InstagramService,
    @Optional() private readonly transports?: ChannelTransportRegistry,
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() private readonly facebook?: FacebookService,
  ) {}

  async sendText(workspaceId: string, conversationId: string, text: string): Promise<{ ok: true; id: string | null; channel: string }> {
    if (!this.channels) {
      const res = (await this.zernio.sendInDbConversation(workspaceId, conversationId, text)) as { id?: string | null };
      return { ok: true, id: res?.id ?? null, channel: "whatsapp" };
    }
    const conv = await this.prisma.conversation.findFirst({
      where: { id: conversationId, workspaceId },
      include: { contact: { select: { id: true, externalId: true, phone: true, name: true } } },
    });
    if (!conv) throw new Error("The conversation no longer exists");
    const channel = await this.channels.forSend(workspaceId, conv);
    const kind = (conv.channel ?? "").toLowerCase();

    if (channel.provider === "zernio") {
      const res = (await this.zernio.sendInDbConversation(workspaceId, conversationId, text)) as { id?: string | null };
      return { ok: true, id: res?.id ?? null, channel: kind };
    }
    if (channel.provider === "meta") {
      if (kind === "whatsapp" && this.whatsapp) {
        const res = (await this.whatsapp.sendInConversation(workspaceId, conversationId, text)) as { wamid?: string; id?: string } | undefined;
        return { ok: true, id: res?.wamid ?? res?.id ?? null, channel: kind };
      }
      // Automated sends: Meta refuses them outside the 24h window (409
      // messaging.window_automation) — a step failure, never a crash.
      if (kind === "instagram" && this.instagram) {
        const res = (await this.instagram.sendInConversation(workspaceId, conversationId, text, undefined, undefined, { automated: true })) as
          | { id?: string; mid?: string }
          | undefined;
        return { ok: true, id: res?.mid ?? res?.id ?? null, channel: kind };
      }
      if (kind === "facebook" && this.facebook && conv.contact?.externalId) {
        const res = (await this.facebook.sendDirectMessage(workspaceId, conv.contact.externalId, text, undefined, { automated: true })) as
          | { id?: string; mid?: string; message_id?: string }
          | undefined;
        return { ok: true, id: res?.message_id ?? res?.mid ?? res?.id ?? null, channel: kind };
      }
      throw new Error(`Workflows can't send ${kind || "this channel"} messages yet`);
    }
    const transport = this.transports?.get(channel.provider);
    if (transport && this.transports && this.realtime) {
      const { message } = await deliverViaTransport(
        { prisma: this.prisma, realtime: this.realtime, channels: this.channels, transports: this.transports, logger: { warn: () => undefined } },
        workspaceId,
        conv as unknown as DeliverableConversation,
        text,
        { from: "ai", extra: { agent: "workflow" } },
      );
      return { ok: true, id: message.id, channel: kind };
    }
    throw new Error(`Workflows can't send through the ${channel.provider} channel`);
  }
}
