import { Injectable } from "@nestjs/common";
import type { Channel, Message } from "@prisma/client";

/** The conversation a transport delivers into (with its contact). */
export interface TransportConversation {
  id: string;
  workspaceId: string;
  channel: string;
  channelId: string | null;
  externalId: string | null;
  contactId: string;
  contact: { id: string; externalId: string | null; phone: string | null; name: string } | null;
}

/**
 * Outbound delivery for channels without a dedicated send route.
 * Registered per provider: T2 adds "telegram", T3 adds "native" (web chat).
 * Zernio and Meta keep their existing send routes. SP-13 reuses this for
 * per-number splits.
 *
 * Contract for `POST /conversations/:id/send`:
 *  1. `sendText` delivers and returns the provider's message id (stored in
 *     `Message.metaMessageId`, e.g. `tg:<channelId>:<message_id>`). It must
 *     NOT write the Message row — the route does, once, after success.
 *  2. `delivered` (optional) runs after the row is written, with the row,
 *     e.g. to emit `widget.message` with the real message id.
 *  3. `disconnect` (optional) is the provider-side teardown on a soft
 *     disconnect (`DELETE /channels/:id`), best effort.
 *  4. `reconnect` (optional) backs `POST /channels/:id/reconnect`: re-runs the
 *     provider registration (Telegram: rotate the secret, setWebhook) and
 *     returns the updated row — `active`, or `error` with a `statusReason`
 *     when the provider step failed. It throws a channels.* HttpException for
 *     a request that cannot proceed (bad token, connected elsewhere). A
 *     provider without it answers 400 channels.transport_unavailable.
 *  5. `typing` (optional) is the AI's "typing…" indicator to the customer.
 */
export interface ChannelTransport {
  readonly provider: string;
  sendText(
    channel: Channel,
    conv: TransportConversation,
    body: string,
  ): Promise<{ providerMessageId: string | null }>;
  delivered?(channel: Channel, conv: TransportConversation, message: Message): Promise<void> | void;
  /**
   * Optional: show (`on`) or clear the "typing…" indicator to the customer
   * while the AI prepares a reply. Best effort: callers ignore failures, and
   * re-send `on` every few seconds while the turn lasts.
   */
  typing?(channel: Channel, conv: TransportConversation, on: boolean): Promise<void> | void;
  disconnect?(channel: Channel): Promise<void>;
  reconnect?(channel: Channel): Promise<Channel>;
}

@Injectable()
export class ChannelTransportRegistry {
  private readonly byProvider = new Map<string, ChannelTransport>();

  register(t: ChannelTransport): void {
    if (this.byProvider.has(t.provider)) {
      throw new Error(`ChannelTransport for "${t.provider}" is already registered`);
    }
    this.byProvider.set(t.provider, t);
  }

  get(provider: string): ChannelTransport | undefined {
    return this.byProvider.get(provider);
  }

  providers(): string[] {
    return [...this.byProvider.keys()];
  }
}
