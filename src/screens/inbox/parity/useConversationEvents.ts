import { useMemo } from "react";
import { useFetch } from "@/api/useFetch";
import { useRealtime } from "@/api/useRealtime";
import {
  CONVERSATION_EVENT_REALTIME,
  conversationEventsPath,
  mergeEvent,
  type ConversationEvent,
} from "./timelineEvents";

/**
 * respond.io parity: a conversation's timeline events — GET
 * /conversations/:id/events (oldest first), kept live by the
 * `conversation.event` realtime push (same socket as `inbox.activity`).
 * `conversationId` null skips (live FB/IG threads have no DB row).
 */
export function useConversationEvents(conversationId: string | null): ConversationEvent[] {
  const q = useFetch<ConversationEvent[]>(conversationId ? conversationEventsPath(conversationId) : null, { staleMs: 30_000 });
  const { setData } = q;
  useRealtime<{ conversationId?: string; event?: ConversationEvent }>(CONVERSATION_EVENT_REALTIME, (p) => {
    if (!conversationId || !p?.event || p.conversationId !== conversationId) return;
    const ev = p.event;
    setData((prev) => mergeEvent(Array.isArray(prev) ? prev : [], ev));
  });
  const data = q.data;
  // keepPreviousData shows the last conversation's rows while the next loads: never under another id.
  return useMemo(
    () => (Array.isArray(data) ? data.filter((e) => e.conversationId === conversationId) : []),
    [data, conversationId],
  );
}
