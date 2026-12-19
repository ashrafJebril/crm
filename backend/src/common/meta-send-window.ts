import type { PrismaService } from "../prisma/prisma.service";
import {
  computeMessagingWindow,
  decideSendPolicy,
  windowRefusal,
  type MessagingWindow,
  type SendPolicy,
} from "../conversations/messaging-window";

/**
 * respond.io parity (parity:meta): the Messenger / Instagram send policy for
 * one stored conversation (see messaging-window.ts):
 * RESPONSE inside 24 h, MESSAGE_TAG + HUMAN_AGENT for staff in the 24 h – 7 d
 * range, a 409 after 7 days (and for automations after 24 h).
 *
 * No stored conversation (a live Graph thread the CRM never stored) → RESPONSE
 * for staff: the CRM cannot tell, so Meta decides.
 */
export async function dmSendPolicy(
  prisma: Pick<PrismaService, "message">,
  workspaceId: string,
  conversationId: string | null,
  channel: "facebook" | "instagram",
  opts: { automated?: boolean; now?: Date } = {},
): Promise<{ policy: SendPolicy; window: MessagingWindow | null }> {
  if (!conversationId) {
    return { policy: { messagingType: "RESPONSE", tag: null }, window: null };
  }
  const last = await prisma.message.findFirst({
    where: { workspaceId, conversationId, from: "them" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  const window = computeMessagingWindow(channel, last?.createdAt ?? null, opts.now ?? new Date());
  const decision = decideSendPolicy(window, { automated: opts.automated });
  if (!decision.ok) throw windowRefusal(decision.reason, window);
  return { policy: decision.policy, window };
}
