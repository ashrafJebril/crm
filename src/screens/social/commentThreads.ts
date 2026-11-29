import type { SocialComment } from "@/lib/types";

export interface CommentThread {
  comment: SocialComment;
  /** Every reply under this comment, however deep, in the order they arrived. */
  replies: SocialComment[];
}

/**
 * Group a post's flat comment list into threads: each top-level comment with
 * its replies under it. Only the top-level comments are sorted; replies keep
 * the order they were written in, so a conversation still reads top to bottom.
 *
 * A reply to a reply joins the same thread (the platforms draw one level of
 * nesting). A reply whose parent is not in the list — deleted, or hidden by
 * the platform — is shown as a top-level comment rather than dropped.
 */
export function threadComments(list: SocialComment[], sort: "top" | "new"): CommentThread[] {
  const byId = new Map(list.map((c) => [c.id, c]));

  const rootOf = (c: SocialComment): SocialComment => {
    let current = c;
    const seen = new Set<string>([c.id]);
    while (current.parentId) {
      const parent = byId.get(current.parentId);
      if (!parent || seen.has(parent.id)) break;
      seen.add(parent.id);
      current = parent;
    }
    return current;
  };

  const threads = new Map<string, CommentThread>();
  for (const c of list) {
    const root = rootOf(c);
    let thread = threads.get(root.id);
    if (!thread) {
      thread = { comment: root, replies: [] };
      threads.set(root.id, thread);
    }
    if (root.id !== c.id) thread.replies.push(c);
  }

  // Map keeps insertion order, which is the list's own (oldest first).
  const out = [...threads.values()];
  if (sort === "top") out.sort((a, b) => b.comment.likes - a.comment.likes);
  else out.reverse();
  return out;
}
