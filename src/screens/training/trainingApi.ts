import { api } from "@/api/client";

/** Mirrors backend LFlag (backend/src/training/training.service.ts), snake_case as l sends it. */
export interface Correction {
  id: string;
  flag_id: string;
  rule: string;
  correct_reply: string;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface Flag {
  id: string;
  agent_id: string;
  message_id: string | null;
  trace_id: string | null;
  customer_message: string;
  ai_reply: string;
  reason: string | null;
  flagged_by_id: string;
  flagged_by_name: string;
  status: "open" | "trained" | "dismissed" | "promoted";
  created_at: string;
  correction: Correction | null;
}

/** Flag an AI reply (CRM message id). A blank reason is left out. */
export function flagReply(messageId: string, reason?: string): Promise<Flag> {
  const r = reason?.trim();
  return api.post<Flag>("/training/flags", r ? { messageId, reason: r } : { messageId });
}

export type FlagFilter = "open" | "trained" | "dismissed" | "all";
export type FlagList = { connected: boolean; flags: Flag[] };

/** Path for the flag list; "all" omits the status. */
export const flagsPath = (status?: FlagFilter) => (status && status !== "all" ? `/training/flags?status=${status}` : "/training/flags");

export const listFlags = (status?: FlagFilter) => api.get<FlagList>(flagsPath(status));
/** Takes up to ~20 s: l drafts a rule from the correction. */
export const trainFlag = (id: string, correctReply: string) =>
  api.post<Flag>(`/training/flags/${encodeURIComponent(id)}/train`, { correctReply });
export const dismissFlag = (id: string) => api.post<Flag>(`/training/flags/${encodeURIComponent(id)}/dismiss`);
export const updateCorrection = (id: string, patch: { rule?: string; correctReply?: string; enabled?: boolean }) =>
  api.patch<Correction>(`/training/corrections/${encodeURIComponent(id)}`, patch);
