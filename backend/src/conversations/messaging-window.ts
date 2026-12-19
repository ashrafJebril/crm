import { ConflictException } from "@nestjs/common";

/**
 * respond.io parity (parity:meta): the per-channel messaging window, as Meta
 * enforces it. Pure.
 *
 * - WhatsApp: free-form messages for 24 h after the customer's last message,
 *   then templates only.
 * - Messenger / Instagram: any message for 24 h; then staff only, sent with
 *   messaging_type MESSAGE_TAG + tag HUMAN_AGENT, until 7 days after the last
 *   message; then nothing until the customer writes again.
 * - Other channels (Telegram, web chat, …) have no window.
 *
 * Echoes and our own messages never open a window: only the customer's
 * (`from: "them"`) last message counts.
 */

export const WINDOW_MS = 24 * 60 * 60 * 1000;
export const HUMAN_AGENT_MS = 7 * 24 * 60 * 60 * 1000;

export type WindowState = "open" | "human_agent" | "template_only" | "closed";

export interface MessagingWindow {
  state: WindowState;
  /** When the 24 h window ends (ISO); past when state is human_agent / template_only. Null without a window or an inbound. */
  expiresAt: string | null;
  /** Messenger / Instagram: when the HUMAN_AGENT range ends (ISO). Null elsewhere. */
  humanAgentUntil: string | null;
}

const META_DM = new Set(["facebook", "messenger", "instagram"]);

export function hasHumanAgentWindow(channel: string): boolean {
  return META_DM.has(String(channel).toLowerCase());
}

export function computeMessagingWindow(
  channel: string,
  lastInboundAt: Date | string | null | undefined,
  now: Date = new Date(),
): MessagingWindow {
  const ch = String(channel ?? "").toLowerCase();
  const last = lastInboundAt ? new Date(lastInboundAt) : null;
  const lastMs = last && Number.isFinite(last.getTime()) ? last.getTime() : null;
  const t = now.getTime();

  if (ch === "whatsapp") {
    if (lastMs === null) return { state: "template_only", expiresAt: null, humanAgentUntil: null };
    const expires = lastMs + WINDOW_MS;
    return { state: t < expires ? "open" : "template_only", expiresAt: new Date(expires).toISOString(), humanAgentUntil: null };
  }
  if (META_DM.has(ch)) {
    if (lastMs === null) return { state: "closed", expiresAt: null, humanAgentUntil: null };
    const expires = lastMs + WINDOW_MS;
    const humanUntil = lastMs + HUMAN_AGENT_MS;
    const state: WindowState = t < expires ? "open" : t < humanUntil ? "human_agent" : "closed";
    return { state, expiresAt: new Date(expires).toISOString(), humanAgentUntil: new Date(humanUntil).toISOString() };
  }
  return { state: "open", expiresAt: null, humanAgentUntil: null };
}

/** The newest customer message time in a loaded thread (messages in any order). */
export function lastInboundOf(messages: ReadonlyArray<{ from: string; createdAt: Date }>): Date | null {
  let best: Date | null = null;
  for (const m of messages) {
    if (m.from === "them" && (!best || m.createdAt > best)) best = m.createdAt;
  }
  return best;
}

// ─── Messenger / Instagram send policy ──────────────────────────────────────

export type SendPolicy =
  | { messagingType: "RESPONSE"; tag: null }
  | { messagingType: "MESSAGE_TAG"; tag: "HUMAN_AGENT" };

export type SendRefusal = "window_closed" | "automation_outside_window";

/**
 * What a Messenger / Instagram send must carry, or why it is refused:
 * - inside 24 h: RESPONSE (staff and automations alike);
 * - 24 h – 7 d: staff → MESSAGE_TAG + HUMAN_AGENT; automations (AI,
 *   workflow, broadcast) are refused;
 * - after 7 d (or no customer message at all): refused.
 */
export function decideSendPolicy(
  window: MessagingWindow,
  opts: { automated?: boolean } = {},
): { ok: true; policy: SendPolicy } | { ok: false; reason: SendRefusal } {
  if (window.state === "open") return { ok: true, policy: { messagingType: "RESPONSE", tag: null } };
  if (window.state === "human_agent") {
    if (opts.automated) return { ok: false, reason: "automation_outside_window" };
    return { ok: true, policy: { messagingType: "MESSAGE_TAG", tag: "HUMAN_AGENT" } };
  }
  return { ok: false, reason: "window_closed" };
}

/** The 409 a refused send answers with (code + bilingual-ready message). */
export function windowRefusal(reason: SendRefusal, window: MessagingWindow): ConflictException {
  const message =
    reason === "automation_outside_window"
      ? "The 24-hour messaging window has closed: only a team member can reply now (HUMAN_AGENT), automated messages are not allowed."
      : "The messaging window is closed: Meta allows no message more than 7 days after the customer's last message. The customer must message first.";
  return new ConflictException({
    statusCode: 409,
    code: reason === "automation_outside_window" ? "messaging.window_automation" : "messaging.window_closed",
    message,
    window,
  });
}

/** The Graph `/messages` body fields for a policy. */
export function policyFields(p: SendPolicy): { messaging_type: string; tag?: string } {
  return p.tag ? { messaging_type: p.messagingType, tag: p.tag } : { messaging_type: p.messagingType };
}
