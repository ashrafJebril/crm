/**
 * "AI answers every conversation" (AgentSettings.answerAll). While it is on,
 * a new conversation on any channel starts with the AI on, instead of waiting
 * for someone to switch it on in the Inbox. Staff can still switch a single
 * conversation off, and a human reply still pauses the AI (aiPausedAt).
 */
type Db = {
  agentSettings?: { findUnique(args: { where: { workspaceId: string }; select: { answerAll: true } }): Promise<{ answerAll: boolean } | null> };
};

/** Whether a conversation created now starts with the AI on. Never throws: unknown means off. */
export async function aiOnForNewConversation(db: unknown, workspaceId: string): Promise<boolean> {
  try {
    const row = await (db as Db).agentSettings?.findUnique({ where: { workspaceId }, select: { answerAll: true } });
    return row?.answerAll === true;
  } catch {
    return false;
  }
}
