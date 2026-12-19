/**
 * respond.io parity: the workflow trigger contract shared by every producer
 * (contacts, routing, meta ingestion, orders) and the workflow engine.
 *
 * Producers emit WORKFLOW_TRIGGER_EVENT through `emitTrigger`; the payload
 * always carries `contact` (with `id`) and, when there is one, `conversation`
 * (with `id`), so steps resolve `trigger.contact.id` / `trigger.conversation.id`
 * exactly like the existing triggers.
 */
import type { EventEmitter2 } from "@nestjs/event-emitter";
import { WORKFLOW_TRIGGER_EVENT, type WorkflowTriggerEvent } from "../workflows/workflow-events";

export const PARITY_TRIGGER_TYPES = [
  /** payload: { contact, conversation, source: "contact"|"user"|"workflow"|"api"|"ad"|"widget", firstMessage? } */
  "conversation_opened",
  /** payload: { contact, conversation, source, category?, summary?, sentiment? } */
  "conversation_closed",
  /** payload: { contact, tag, action: "added"|"removed" } */
  "contact_tag_updated",
  /** payload: { contact, field: string (key), value, oldValue } */
  "contact_field_updated",
  /** payload: { contact, from: string|null, to: string|null, conversation? } */
  "lifecycle_updated",
  /** payload: { contact, conversation, ad: { id, name, adsetName, campaignName, headline, sourceUrl, ctwaClid, channel, firstMessage, referredAt } } */
  "click_to_chat_ad",
  /** payload: { contact, order: { id, publicId, value, currency, status }, conversation? } */
  "order_created",
  /** payload: { contact, conversation?, triggeredBy: { type: "workflow"|"ai"|"user", id } } — started by a step, the AI or a user. */
  "manual",
  /** payload: { contact, conversation, shortcut: { id, values } } — an agent ran a shortcut from the inbox. */
  "shortcut",
] as const;
export type ParityTriggerType = (typeof PARITY_TRIGGER_TYPES)[number];

export interface TriggerContact {
  id: string;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  lifecycle?: string | null;
  [k: string]: unknown;
}
export interface TriggerConversation {
  id: string;
  channel?: string | null;
  channelId?: string | null;
  [k: string]: unknown;
}

/** Fire-and-forget: a missing emitter (unit tests, scripts) is a no-op. */
export function emitTrigger(
  events: EventEmitter2 | undefined | null,
  workspaceId: string,
  triggerType: ParityTriggerType,
  payload: { contact: TriggerContact; conversation?: TriggerConversation | null; [k: string]: unknown },
): void {
  if (!events) return;
  const evt: WorkflowTriggerEvent = { workspaceId, triggerType, payload };
  events.emit(WORKFLOW_TRIGGER_EVENT, evt);
}
