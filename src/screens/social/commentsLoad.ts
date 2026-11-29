/**
 * Loading a post's comments. Each request is a live call through Zernio to
 * the platform, so it is slow; the screen makes up for that by showing what
 * it already knows and by asking early.
 */

/** A fetched comment list is reused, with no new request, for this long. */
export const COMMENTS_STALE_MS = 30_000;
/** How long the pointer rests on a post before its comments are asked for. */
export const HOVER_PREFETCH_MS = 150;
/** How many posts at the top of the feed are asked for up front. */
export const PREFETCH_TOP = 3;

export const commentsPath = (platform: string, nativePostId: string) =>
  `/integrations/zernio/comments?platform=${platform}&postId=${encodeURIComponent(nativePostId)}`;

/**
 * The rows to put on screen for the open post, or null to leave the screen
 * as it is.
 *
 * `data` is whatever the request hook holds right now, which is not always
 * this post's answer: while a request is in flight it is the cached copy, or
 * (for a post never fetched) the PREVIOUS post's list.
 * - Finished: the answer, narrowed to this post.
 * - In flight, comments already on screen for this post: null. What is shown
 *   may include a reply the user just sent that the cached copy lacks.
 * - In flight, nothing on screen yet: the cached rows, when they are
 *   certainly this post's. An empty list could be the previous post's
 *   filtered away, so it waits for the answer.
 */
export function commentsToShow<T extends { postId?: string | null }>(o: {
  data: T[] | null;
  loading: boolean;
  nativePostId: string;
  /** Comments for this post are already on screen. */
  known: boolean;
}): T[] | null {
  if (!o.data) return null;
  if (!o.loading) return o.data.filter((c) => c.postId === o.nativePostId);
  if (o.known) return null;
  return o.data.length > 0 && o.data.every((c) => c.postId === o.nativePostId) ? o.data : null;
}

/**
 * The posts whose comments are worth asking for before anyone clicks: the
 * first few in the feed that are not the open one (already loading) and are
 * not known to have no comments.
 */
export function prefetchTargets<P extends { id: string; commentCount?: number | null }>(
  feed: P[],
  openId: string | null,
  nativeIdOf: (id: string) => string | null | undefined,
  top = PREFETCH_TOP,
): string[] {
  const out: string[] = [];
  for (const p of feed.slice(0, top + 1)) {
    if (out.length === top) break;
    if (p.id === openId || p.commentCount === 0) continue;
    const native = nativeIdOf(p.id);
    if (native) out.push(native);
  }
  return out;
}
