import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTweaks } from "@/tweaks/context";
import { makeTx } from "@/lib/tx";
import { useAuth } from "@/auth/context";
import { useRealtime } from "@/api/useRealtime";
import { PostWizard } from "@/components/postWizard/PostWizard";
import { PageHeader } from "@/components/PageHeader";
import { Avatar } from "@/components/Avatar";
import { CommentSkeleton, PostCardSkeleton } from "@/components/Skeleton";
import { feedState, isFeedPending, type FeedState } from "./social/feedState";
import { threadComments } from "./social/commentThreads";
import { IMPORT_POLL_MS, type ImportStatusResponse } from "./social/importProgress";
import { ImportBanner } from "./social/ImportBanner";
import {
  LayoutToggle,
  PostDetailMedia,
  PostRow,
  PostStats,
  PostTile,
  formatCount,
  readFeedLayout,
  saveFeedLayout,
  type FeedLayout,
  type PostPicture,
} from "./social/FeedViews";
import {
  IconBolt,
  IconCheckCircle,
  IconChev,
  IconHand,
  IconSend,
  IconStar,
} from "@/icons";
import { SOCIAL_POSTS } from "@/data/social";
import { PLATFORM_LABEL } from "@/lib/types";
import type { SocialComment, SocialPlatform, SocialPost } from "@/lib/types";
import { fetchQueryKey, prefetchFetch, useFetch, useMutation } from "@/api/useFetch";
import { useQueryClient } from "@tanstack/react-query";
import {
  COMMENTS_STALE_MS,
  HOVER_PREFETCH_MS,
  commentsPath,
  commentsToShow,
  prefetchTargets,
} from "./social/commentsLoad";
import { api } from "@/api/client";
import { ComposeModal } from "@/components/ComposeModal";
import { ScheduledPanel } from "@/components/ScheduledPanel";
import { ContentCalendar } from "@/screens/social/ContentCalendar";

/* ── Live Facebook API shapes ────────────────────────────────────────────── */

interface LiveFbPost {
  id: string;
  /** The post's id on the platform itself; comments are keyed by it. */
  nativeId?: string | null;
  body: string;
  mediaUrl?: string;
  /** The picture at full size; `mediaUrl` is the small one. */
  fullMediaUrl?: string | null;
  isVideo?: boolean;
  mediaCount?: number;
  attachmentType?: string;
  attachmentTitle?: string;
  permalink?: string;
  createdAt: string;
  likes: number;
  comments: number;
  shares: number;
  views?: number | null;
  reach?: number | null;
}

interface LiveFbComment {
  id: string;
  /** The native id of the post this comment is on. */
  postId?: string | null;
  author: string;
  authorId?: string;
  authorUsername?: string | null;
  authorAvatar?: string | null;
  body: string;
  likes: number;
  at: string;
  replyCount: number;
  accountId?: string | null;
  /** The comment this one replies to; null on a top-level comment. */
  parentId?: string | null;
}

/** One number in the insights column. */
function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div
      style={{
        border: "1px solid var(--line-soft)",
        borderRadius: 10,
        padding: 12,
        background: "var(--bg)",
      }}
    >
      <div
        className="mono muted"
        style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: 0.06 }}
      >
        {label}
      </div>
      <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4 }}>{value}</div>
    </div>
  );
}

/* ── Inline platform glyphs ──────────────────────────────────────────────── */

interface GlyphProps {
  size?: number;
}

function FbGlyph({ size = 12 }: GlyphProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M14 8h2.5V5H14c-2 0-3.5 1.5-3.5 3.5V11H8v3h2.5v7H14v-7h2.5l.5-3H14V9c0-.6.4-1 1-1z"
        fill="#fff"
      />
    </svg>
  );
}

function IgGlyph({ size = 12 }: GlyphProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="#fff"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="0.6" fill="#fff" stroke="none" />
    </svg>
  );
}

function TkGlyph({ size = 12 }: GlyphProps) {
  // Abstract music-note mark — not brand-perfect, intentionally so.
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="#fff"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M10 5v10.5a3 3 0 1 1-3-3" />
      <path d="M10 5c.5 2.6 2.4 4.5 5 5" />
      <path d="M10 5c.2 1.5 1 2.6 2 3.4" opacity={0.55} />
    </svg>
  );
}

const PLATFORM_BG: Record<SocialPlatform, string> = {
  facebook: "#1877F2",
  instagram:
    "linear-gradient(135deg, #f09433 0%, #e6683c 25%, #dc2743 50%, #cc2366 75%, #bc1888 100%)",
  tiktok: "linear-gradient(135deg, #25F4EE 0%, #111 50%, #FE2C55 100%)",
};

interface PlatformMarkProps {
  platform: SocialPlatform;
  size?: number;
}

function PlatformMark({ platform, size = 18 }: PlatformMarkProps) {
  const glyphSize = Math.round(size * 0.7);
  const Glyph =
    platform === "facebook" ? FbGlyph : platform === "instagram" ? IgGlyph : TkGlyph;
  return (
    <span
      title={PLATFORM_LABEL[platform]}
      style={{
        width: size,
        height: size,
        borderRadius: Math.max(4, Math.round(size * 0.28)),
        background: PLATFORM_BG[platform],
        display: "inline-grid",
        placeItems: "center",
        flex: "0 0 auto",
        boxShadow: "0 0 0 1.5px var(--bg)",
      }}
    >
      <Glyph size={glyphSize} />
    </span>
  );
}

/* ── Helpers ─────────────────────────────────────────────────────────────── */

// TikTok stays in the SocialPlatform type but is hidden until we support it.
const PLATFORMS: SocialPlatform[] = ["facebook", "instagram"];

interface CommentSheet {
  comments: SocialComment[];
}

type CommentMap = Record<string, CommentSheet>;
type SortMode = "top" | "new";

/** Compact, locale-agnostic timestamp display for live posts/comments. */
function formatCompactDate(iso: string | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const diffMs = Date.now() - t;
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "now";
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d`;
  const d = new Date(t);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function makeHandle(name: string | undefined): string {
  return "@" + (name ?? "page").toLowerCase().replace(/\s+/g, "");
}

/* ── Screen ──────────────────────────────────────────────────────────────── */

function SocialImpl() {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const { user } = useAuth();
  const isAr = t.lang === "ar";

  const [platform, setPlatform] = useState<SocialPlatform>("facebook");
  const [sortMode, setSortMode] = useState<SortMode>("top");
  const [draft, setDraft] = useState<string>("");
  const [composeOpen, setComposeOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [scheduledRefresh, setScheduledRefresh] = useState(0);
  const [view, setView] = useState<"feed" | "calendar">("feed");

  // Comment the composer is currently replying to (Zernio only supports
  // replies, not top-level comments, so the composer is reply-only).
  const [replyTo, setReplyTo] = useState<SocialComment | null>(null);

  // Per-post local comment overrides (additions + like toggles).
  const [overrides, setOverrides] = useState<CommentMap>({});

  // Currently-selected post id, per platform.
  const [selectedByPlatform, setSelectedByPlatform] = useState<
    Record<SocialPlatform, string | null>
  >({ facebook: null, instagram: null, tiktok: null });

  /* ── Zernio integrations (FB/IG connect + feeds) ──────────────────────── */
  // FB/IG connect through Zernio now. Connection state comes from the Zernio
  // account list; the feed comes from Zernio's /posts (a page's existing posts
  // backfill via Zernio's ~90-min external sync, so it can be sparse at first).
  const zernioStatusQ = useFetch<{
    accounts?: { platform: string; accountId?: string | null; name?: string | null }[];
  }>("/integrations/zernio/status");
  const zernioAccount = (p: string) =>
    zernioStatusQ.data?.accounts?.find((a) => a.platform === p);

  // Zernio backfills a newly connected account's existing posts over ~90 min.
  // While that runs, poll the status and that platform's feed so posts appear
  // without a refresh, and show progress instead of "no posts".
  const hasZernioAccount = (zernioStatusQ.data?.accounts?.length ?? 0) > 0;
  const [importPolling, setImportPolling] = useState(false);
  const importQ = useFetch<ImportStatusResponse>(
    hasZernioAccount ? "/integrations/zernio/import-status" : null,
    { pollMs: importPolling ? IMPORT_POLL_MS : 0 },
  );
  const fbImporting = importQ.data?.facebook?.importing === true;
  const igImporting = importQ.data?.instagram?.importing === true;
  useEffect(() => {
    setImportPolling(fbImporting || igImporting);
  }, [fbImporting, igImporting]);

  const fbConnected = !!zernioAccount("facebook");
  const fbPageName = zernioAccount("facebook")?.name ?? undefined;
  const isFbLive = platform === "facebook" && fbConnected;

  const liveFbQ = useFetch<LiveFbPost[]>(
    fbConnected ? "/integrations/zernio/posts?platform=facebook" : null,
    { pollMs: fbImporting ? IMPORT_POLL_MS : 0 },
  );

  // Set of post IDs that came from the live feed (for source-of-truth checks).
  const liveFbPostIds = useMemo<Set<string>>(() => {
    const s = new Set<string>();
    for (const p of liveFbQ.data ?? []) s.add(p.id);
    return s;
  }, [liveFbQ.data]);

  // Build SocialPost-shaped objects from live API data. We carry mediaUrl on
  // a side-channel map (`liveMediaMap`) since SocialPost doesn't have that
  // field — we look it up at render time.
  const livePosts: SocialPost[] = useMemo(() => {
    if (!liveFbQ.data) return [];
    return liveFbQ.data.map<SocialPost>((p) => ({
      id: p.id,
      platform: "facebook",
      author: fbPageName ?? "Facebook Page",
      authorHandle: makeHandle(fbPageName),
      authorVerified: true,
      body: p.body,
      bodyAr: undefined,
      mediaLabel: p.attachmentTitle ?? "Post",
      postedAt: formatCompactDate(p.createdAt),
      likes: p.likes,
      shares: p.shares,
      commentCount: p.comments,
      views: p.views ?? null,
      reach: p.reach ?? null,
      comments: [],
    }));
  }, [liveFbQ.data, fbPageName]);

  /* ── Live Instagram integration ───────────────────────────────────────── */
  interface LiveIgPost {
    id: string;
    nativeId?: string | null;
    body: string;
    mediaUrl?: string;
    fullMediaUrl?: string | null;
    isVideo?: boolean;
    mediaCount?: number;
    attachmentType?: string;
    permalink?: string;
    createdAt?: string;
    likes: number;
    comments: number;
    shares: number;
    views?: number | null;
    reach?: number | null;
  }
  const igConnected = !!zernioAccount("instagram");
  const igUsername = zernioAccount("instagram")?.name ?? undefined;

  const liveIgQ = useFetch<LiveIgPost[]>(
    igConnected ? "/integrations/zernio/posts?platform=instagram" : null,
    { pollMs: igImporting ? IMPORT_POLL_MS : 0 },
  );

  /**
   * Refresh both feeds.
   *
   * The feed is only ever as fresh as Zernio's sync of a page's OWN posts: a
   * post made directly in Instagram is absent from Zernio until it catches up
   * (confirmed in production 2026-11-25 — Zernio's own endpoints were a day
   * behind a post made that morning). So the feed can be right and look wrong,
   * and the user needs a way to ask again.
   */
  const [refreshing, setRefreshing] = useState(false);
  const refetchFeeds = () => {
    void zernioStatusQ.refetch();
    if (fbConnected) void liveFbQ.refetch();
    if (igConnected) void liveIgQ.refetch();
    setScheduledRefresh((n) => n + 1);
  };

  /**
   * Refresh asks Zernio to pull from the platform FIRST, then re-reads.
   *
   * Re-reading alone is close to useless: Zernio's background sync refreshes
   * an account at most every ~90 minutes, and in production a Facebook Page
   * sat at zero posts for six hours while the Page plainly had nine. The
   * on-demand sync returned all nine instantly.
   */
  const refreshFeeds = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await api.post("/integrations/zernio/sync-external-posts", {});
    } catch {
      // Still re-read: the sync is the bonus, the refetch is the floor.
    } finally {
      refetchFeeds();
      setRefreshing(false);
    }
  };

  // The backend emits this when Zernio reports `analytics.synced`, i.e. it has
  // finished pulling posts created outside the CRM. Pick them up without
  // making the user guess when to reload.
  // A webhook already means Zernio has the posts, so only re-read.
  useRealtime("social.updated", () => refetchFeeds());

  /** The accounts actually connected, for the page subtitle. */
  /**
   * The accounts actually connected, for the page subtitle.
   *
   * Deduplicated: a workspace commonly connects Instagram, Facebook and
   * WhatsApp all under the same brand name, and listing it three times read as
   * "across Kewy and Kewy and Kewy".
   */
  const connectedNames = useMemo(
    () =>
      [
        ...new Set(
          (zernioStatusQ.data?.accounts ?? [])
            .map((a) => a.name?.trim())
            .filter((n): n is string => !!n),
        ),
      ].slice(0, 3),
    [zernioStatusQ.data],
  );

  /** "A", "A and B", "A, B and C" — with the list separator the language uses. */
  const joinNames = (names: string[], and: string, comma: string) => {
    if (names.length <= 1) return names[0] ?? "";
    const last = names[names.length - 1];
    return `${names.slice(0, -1).join(comma)} ${and} ${last}`;
  };

  // Until the status request answers, connection is unknown, not "off" —
  // otherwise every cold load flashes "not connected" and 0 posts.
  const statusLoaded = zernioStatusQ.data !== null;
  const fbFeed = feedState({
    statusLoaded,
    statusError: zernioStatusQ.error,
    connected: fbConnected,
    postsLoaded: liveFbQ.data !== null,
    postsError: liveFbQ.error,
  });
  const igFeed = feedState({
    statusLoaded,
    statusError: zernioStatusQ.error,
    connected: igConnected,
    postsLoaded: liveIgQ.data !== null,
    postsError: liveIgQ.error,
  });
  const feedFor = (p: SocialPlatform): FeedState =>
    p === "facebook" ? fbFeed : p === "instagram" ? igFeed : "ready";
  const currentFeed = feedFor(platform);
  const feedPending = isFeedPending(currentFeed);

  const liveIgPostIds = useMemo<Set<string>>(() => {
    const s = new Set<string>();
    for (const p of liveIgQ.data ?? []) s.add(p.id);
    return s;
  }, [liveIgQ.data]);

  const liveIgPosts: SocialPost[] = useMemo(() => {
    if (!liveIgQ.data) return [];
    return liveIgQ.data.map<SocialPost>((p) => ({
      id: p.id,
      platform: "instagram",
      author: igUsername ?? "Instagram",
      authorHandle: makeHandle(igUsername),
      authorVerified: true,
      body: p.body,
      bodyAr: undefined,
      mediaLabel: p.attachmentType ?? "Post",
      postedAt: formatCompactDate(p.createdAt ?? ""),
      likes: p.likes,
      shares: p.shares,
      commentCount: p.comments,
      views: p.views ?? null,
      reach: p.reach ?? null,
      comments: [],
    }));
  }, [liveIgQ.data, igUsername]);

  const liveMediaMap = useMemo<Record<string, PostPicture>>(() => {
    const m: Record<string, PostPicture> = {};
    for (const p of [...(liveFbQ.data ?? []), ...(liveIgQ.data ?? [])]) {
      if (!p.mediaUrl && !p.fullMediaUrl) continue;
      m[p.id] = {
        thumb: p.mediaUrl,
        full: p.fullMediaUrl ?? undefined,
        isVideo: p.isVideo,
        count: p.mediaCount,
      };
    }
    return m;
  }, [liveFbQ.data, liveIgQ.data]);

  // List or grid, remembered between visits.
  const [feedLayout, setFeedLayout] = useState<FeedLayout>(readFeedLayout);
  const chooseFeedLayout = (next: FeedLayout) => {
    setFeedLayout(next);
    saveFeedLayout(next);
  };

  /* ── Per-platform feed (memoized) ─────────────────────────────────────── */
  // No mock fallback — when an integration isn't connected (or has no posts),
  // show an empty state rather than seeded demo content. The seeded
  // `SOCIAL_POSTS` array is kept only for the IG/TikTok "coming soon" tabs
  // until we build real feeds for them.
  const feed: SocialPost[] = useMemo(() => {
    if (platform === "facebook") return fbConnected ? livePosts : [];
    if (platform === "instagram") return igConnected ? liveIgPosts : [];
    return [];
  }, [platform, fbConnected, livePosts, igConnected, liveIgPosts]);

  const platformCounts = useMemo<Record<SocialPlatform, number>>(() => {
    return {
      facebook: fbConnected ? livePosts.length : 0,
      instagram: igConnected ? liveIgPosts.length : 0,
      tiktok: 0,
    };
  }, [fbConnected, livePosts.length, igConnected, liveIgPosts.length]);
  void SOCIAL_POSTS;

  // Fall back to the platform's first post if nothing chosen yet.
  const selectedId = selectedByPlatform[platform] ?? feed[0]?.id ?? null;
  const baseSelected = useMemo(
    () => feed.find((p) => p.id === selectedId) ?? feed[0] ?? null,
    [feed, selectedId],
  );

  // If the currently-selected post came from a live feed (FB or IG), load
  // its comments from the backend on demand. Both endpoints return the same
  // shape (LiveFbComment).
  const selectedIsLive =
    baseSelected !== null &&
    ((baseSelected.platform === "facebook" && liveFbPostIds.has(baseSelected.id)) ||
      (baseSelected.platform === "instagram" && liveIgPostIds.has(baseSelected.id)));
  // Comments are asked for ONE post, by its id on the platform. Asking for
  // the platform alone returned every comment on the page, and the panel
  // showed that same list under whichever post was open.
  const nativeIdByPost = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of [...(liveFbQ.data ?? []), ...(liveIgQ.data ?? [])]) if (p.nativeId) m.set(p.id, p.nativeId);
    return m;
  }, [liveFbQ.data, liveIgQ.data]);
  const selectedNativeId = selectedIsLive && baseSelected ? (nativeIdByPost.get(baseSelected.id) ?? null) : null;
  // A fetched list is reused for a short while, so a post warmed up by a
  // hover (below) opens without a second request.
  const liveCommentsQ = useFetch<LiveFbComment[]>(
    selectedNativeId && baseSelected ? commentsPath(baseSelected.platform, selectedNativeId) : null,
    { staleMs: COMMENTS_STALE_MS },
  );

  // The posts whose comments are on screen-ready: once a post's comments have
  // been shown they stay shown on every return to it, while a fresh copy
  // loads behind them. Only a post never seen before waits on the skeleton.
  // (It used to wait on every switch, so reopening a post a minute later
  // meant sitting through the same slow request again.)
  const [knownComments, setKnownComments] = useState<ReadonlySet<string>>(() => new Set());

  // Mirror server-fetched comments into our local override map so that
  // the rest of the screen (sorting, like-toggle, composer) keeps working
  // unchanged. A layout effect, so comments that are already in hand are on
  // screen in the same paint as the post, with no one-frame skeleton.
  useLayoutEffect(() => {
    if (!selectedNativeId || !baseSelected) return;
    // While a request is in flight, `data` may be the previous post's list
    // (useFetch keeps the last result on a key change) or this post's cached
    // copy; commentsToShow tells them apart.
    const list = commentsToShow({
      data: liveCommentsQ.data,
      loading: liveCommentsQ.loading,
      nativePostId: selectedNativeId,
      known: knownComments.has(baseSelected.id),
    });
    if (!list) return;
    const mapped: SocialComment[] = list.map((c) => ({
      id: c.id,
      author: c.author,
      // The platform's own handle when it gives one; guessing from the
      // display name only works while the two happen to match.
      authorHandle: c.authorUsername ? `@${c.authorUsername}` : makeHandle(c.author),
      authorAvatar: c.authorAvatar ?? null,
      body: c.body,
      likes: c.likes,
      at: formatCompactDate(c.at),
      accountId: c.accountId,
      parentId: c.parentId ?? null,
    }));
    setOverrides((prev) => {
      const existing = prev[baseSelected.id]?.comments;
      // Avoid an infinite loop: only update if shape differs.
      if (
        existing &&
        existing.length === mapped.length &&
        existing.every((c, i) => c.id === mapped[i]?.id)
      ) {
        return prev;
      }
      return { ...prev, [baseSelected.id]: { comments: mapped } };
    });
    const id = baseSelected.id;
    setKnownComments((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
  }, [selectedNativeId, liveCommentsQ.data, liveCommentsQ.loading, baseSelected, knownComments]);

  // Whether there are comments to show for the selected post; the skeleton
  // shows until then. A post with no native id has no comments to ask for,
  // so nothing loads.
  const commentsAreFresh =
    !selectedNativeId ||
    liveCommentsQ.error !== null ||
    (baseSelected !== null && knownComments.has(baseSelected.id));

  /* ── Asking for comments early ────────────────────────────────────────── */
  const queryClient = useQueryClient();
  const warmComments = useCallback(
    (platform: SocialPlatform, nativePostId: string) => {
      // A failed warm-up is not an error anyone asked about; opening the post
      // asks again and reports it then.
      void prefetchFetch(queryClient, commentsPath(platform, nativePostId), { staleMs: COMMENTS_STALE_MS }).catch(() => undefined);
    },
    [queryClient],
  );
  // After a comment is posted or deleted the cached list is out of date:
  // the next visit to that post fetches again instead of reusing it.
  const markCommentsStale = useCallback(
    (platform: SocialPlatform, nativePostId: string | null | undefined) => {
      if (!nativePostId) return;
      void queryClient.invalidateQueries({ queryKey: fetchQueryKey(commentsPath(platform, nativePostId)), refetchType: "none" });
    },
    [queryClient],
  );

  // The first few posts of the feed, as soon as it is on screen.
  const topTargets = useMemo(
    () => prefetchTargets(feed, baseSelected?.id ?? null, (id) => nativeIdByPost.get(id)).join("\n"),
    [feed, baseSelected?.id, nativeIdByPost],
  );
  // Once each per visit to the screen: without this, every change of
  // selection after the reuse window would ask for the same three again.
  const warmedTop = useRef(new Set<string>());
  useEffect(() => {
    if (platform === "tiktok" || !topTargets) return;
    for (const nativePostId of topTargets.split("\n")) {
      if (warmedTop.current.has(nativePostId)) continue;
      warmedTop.current.add(nativePostId);
      warmComments(platform, nativePostId);
    }
  }, [platform, topTargets, warmComments]);

  // A post the pointer rests on. Sweeping across the list asks for nothing.
  const hoverTimer = useRef<number | null>(null);
  const hoverPost = (post: SocialPost, hovering: boolean) => {
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    const nativePostId = nativeIdByPost.get(post.id);
    if (!hovering || !nativePostId || post.id === baseSelected?.id) return;
    hoverTimer.current = window.setTimeout(() => warmComments(post.platform, nativePostId), HOVER_PREFETCH_MS);
  };
  useEffect(() => () => {
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
  }, []);

  // Apply overrides on top of the base selected post.
  const selected: SocialPost | null = useMemo(() => {
    if (!baseSelected) return null;
    const override = overrides[baseSelected.id];
    if (!override) return baseSelected;
    return { ...baseSelected, comments: override.comments };
  }, [baseSelected, overrides]);

  /* ── Zernio comment mutations (reply + delete) ────────────────────────── */
  // Comment writes flow through Zernio: replies address a parent comment,
  // and (verified live) omitting the parent creates a TOP-LEVEL comment on
  // the post — so the composer works with or without a selected comment.
  // Post edit/delete on externally-published posts remains unsupported.
  const zernioReplyMut = useMutation<
    { commentId: string; message: string; accountId?: string },
    { id: string | null }
  >((input) =>
    api.post(`/integrations/zernio/comments/${input.commentId}/reply`, {
      message: input.message,
      accountId: input.accountId,
    }),
  );

  const zernioTopLevelMut = useMutation<
    { postId: string; message: string; accountId: string },
    { id: string | null }
  >((input) =>
    api.post(`/integrations/zernio/posts/${input.postId}/comments`, {
      message: input.message,
      accountId: input.accountId,
    }),
  );

  // Composer failures surface inline instead of silently rolling back.
  const [composerError, setComposerError] = useState<string | null>(null);

  const zernioDeleteMut = useMutation<
    { commentId: string; accountId?: string },
    { ok: boolean }
  >((input) =>
    api.delete(
      `/integrations/zernio/comments/${input.commentId}` +
        (input.accountId ? `?accountId=${encodeURIComponent(input.accountId)}` : ""),
    ),
  );

  function deleteComment(c: SocialComment) {
    if (!selected) return;
    const isLocalOnly = c.id.includes("-local-");
    const postId = selected.id;
    // Optimistic remove
    const before = getCurrentComments(selected);
    const after = before.filter((x) => x.id !== c.id);
    writeComments(postId, after);
    if (isLocalOnly) return; // never made it to the platform, nothing to call
    if (!liveFbPostIds.has(postId) && !liveIgPostIds.has(postId)) return;
    const platformOfPost = selected.platform;
    const nativePostId = nativeIdByPost.get(postId);
    zernioDeleteMut
      .mutate({ commentId: c.id, accountId: c.accountId ?? undefined })
      .then(() => markCommentsStale(platformOfPost, nativePostId))
      .catch(() => {
        // Restore on failure so the operator sees the comment didn't actually delete.
        writeComments(postId, before);
      });
  }

  /* ── Insights for the active platform ─────────────────────────────────── */
  const insights = useMemo(() => {
    const posts = feed;
    let likes = 0;
    let comments = 0;
    let views = 0;
    let reach = 0;
    let topPost: SocialPost | null = null;
    for (const p of posts) {
      likes += p.likes;
      // `comments` is only filled for the post that is open, so summing it
      // reported 0 across a feed that plainly had comments on it.
      comments += p.commentCount ?? p.comments.length;
      views += p.views ?? 0;
      reach += p.reach ?? 0;
      if (!topPost || p.likes > topPost.likes) topPost = p;
    }
    return {
      posts: posts.length,
      likes,
      comments,
      views,
      reach,
      topPost,
    };
  }, [feed]);

  /* ── Sorted comment view ──────────────────────────────────────────────── */
  // Threads, not a flat list: a reply sits under the comment it answers.
  // Sorting a flat list put the page's own replies beside the comments they
  // answered, as though they were new comments on the post.
  const commentThreads = useMemo(
    () => (selected ? threadComments(selected.comments, sortMode) : []),
    [selected, sortMode],
  );
  const sortedComments: SocialComment[] = useMemo(
    () => commentThreads.flatMap((t) => [t.comment, ...t.replies]),
    [commentThreads],
  );
  const replyIds = useMemo(
    () => new Set(commentThreads.flatMap((t) => t.replies.map((r) => r.id))),
    [commentThreads],
  );

  /* ── Mutations on local state ─────────────────────────────────────────── */
  function getCurrentComments(post: SocialPost): SocialComment[] {
    return overrides[post.id]?.comments ?? post.comments;
  }

  function writeComments(postId: string, next: SocialComment[]) {
    setOverrides((prev) => ({ ...prev, [postId]: { comments: next } }));
  }

  function toggleLike(commentId: string) {
    if (!selected) return;
    const current = getCurrentComments(selected);
    const next = current.map((c) =>
      c.id === commentId
        ? {
            ...c,
            liked: !c.liked,
            likes: c.likes + (c.liked ? -1 : 1),
          }
        : c,
    );
    writeComments(selected.id, next);
  }

  function submitComment() {
    if (!selected || !user) return;
    const body = draft.trim();
    if (!body) return;
    // Top-level comments post as the workspace's own account on that platform.
    const ownAccountId = zernioAccount(selected.platform)?.accountId ?? null;
    if (!replyTo && !ownAccountId) {
      setComposerError(
        tx("This platform isn't connected for commenting.", "هذه المنصة غير متصلة للتعليق."),
      );
      return;
    }
    const localId = `${selected.id}-local-${Date.now()}`;
    const newComment: SocialComment = {
      id: localId,
      author: user.name,
      authorHandle: `@${user.email.split("@")[0] ?? "you"}`,
      body,
      likes: 0,
      at: tx("now", "الآن"),
      // A reply shows under its comment straight away, not at the end.
      parentId: replyTo?.id ?? null,
    };
    const postId = selected.id;
    writeComments(postId, [...getCurrentComments(selected), newComment]);
    setDraft("");
    setComposerError(null);
    const request = replyTo
      ? zernioReplyMut.mutate({
          commentId: replyTo.id,
          message: body,
          accountId: replyTo.accountId ?? undefined,
        })
      : zernioTopLevelMut.mutate({
          postId,
          message: body,
          accountId: ownAccountId!,
        });
    const platformOfPost = selected.platform;
    const nativePostId = nativeIdByPost.get(postId);
    request
      .then((res) => {
        markCommentsStale(platformOfPost, nativePostId);
        if (res.id) {
          setOverrides((prev) => {
            const list = prev[postId]?.comments ?? [];
            return {
              ...prev,
              [postId]: { comments: list.map((c) => (c.id === localId ? { ...c, id: res.id! } : c)) },
            };
          });
        }
        setReplyTo(null);
      })
      .catch(() => {
        // Roll back the optimistic row so a failed post isn't shown as live,
        // and say so — restore the draft so nothing typed is lost.
        setOverrides((prev) => {
          const list = prev[postId]?.comments ?? [];
          return { ...prev, [postId]: { comments: list.filter((c) => c.id !== localId) } };
        });
        setDraft(body);
        setComposerError(
          replyTo
            ? tx("Couldn't post the reply.", "تعذر نشر الرد.")
            : tx("Couldn't post the comment.", "تعذر نشر التعليق."),
        );
      });
  }

  function selectPlatform(p: SocialPlatform) {
    setPlatform(p);
    setReplyTo(null);
  }

  function selectPost(id: string) {
    setSelectedByPlatform((prev) => ({ ...prev, [platform]: id }));
    setReplyTo(null);
  }

  /** One post in the feed: a row in the list, a tile in the grid. */
  const renderPost = (post: SocialPost) => {
    const Item = feedLayout === "grid" ? PostTile : PostRow;
    return (
      <Item
        key={post.id}
        post={post}
        picture={liveMediaMap[post.id]}
        body={isAr && post.bodyAr ? post.bodyAr : post.body}
        comments={getCurrentComments(post).length || post.commentCount || 0}
        active={selected?.id === post.id}
        onSelect={() => selectPost(post.id)}
        onHover={(hovering) => hoverPost(post, hovering)}
        tx={tx}
      />
    );
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
      }}
    >
      <PageHeader
        title={tx("Social", "التواصل الاجتماعي")}
        // Was hardcoded to a former tenant's name ("Samemha"), which showed on
        // every workspace regardless of what was connected. Name the accounts
        // actually linked instead.
        subtitle={
          connectedNames.length
            ? tx(
                `Posts and comments across ${joinNames(connectedNames, "and", ", ")}`,
                `المنشورات والتعليقات على ${joinNames(connectedNames, "و", "، ")}`,
              )
            : tx(
                "Posts and comments across your connected channels",
                "المنشورات والتعليقات على قنواتك المرتبطة",
              )
        }
        actions={
          <>
            <button
              className="btn"
              disabled={refreshing}
              onClick={() => void refreshFeeds()}
              title={tx(
                "Posts made directly on Instagram or Facebook appear once Zernio syncs them.",
                "المنشورات المضافة مباشرة من إنستغرام أو فيسبوك تظهر بعد أن يزامنها Zernio.",
              )}
            >
              {refreshing ? tx("Refreshing…", "جارٍ التحديث…") : tx("Refresh", "تحديث")}
            </button>
            <button className="btn" onClick={() => setWizardOpen(true)}>
              {tx("New post", "منشور جديد")}
            </button>
            <button className="btn primary" onClick={() => setComposeOpen(true)}>
              <IconBolt w={13} />
              {tx("Quick post", "منشور سريع")}
            </button>
          </>
        }
      />

      <div className="tabs" style={{ padding: "0 24px" }}>
        {PLATFORMS.map((p) => (
          <button
            key={p}
            className={`tab ${platform === p ? "active" : ""}`.trim()}
            onClick={() => selectPlatform(p)}
            type="button"
          >
            <PlatformMark platform={p} size={16} />
            <span>{PLATFORM_LABEL[p]}</span>
            <span className="count" aria-busy={isFeedPending(feedFor(p))}>
              {isFeedPending(feedFor(p)) ? "…" : platformCounts[p]}
            </span>
          </button>
        ))}
      </div>

      <div style={{ display: "flex", gap: 6, padding: "10px 24px 0" }}>
        {(["feed", "calendar"] as const).map((v) => (
          <button
            key={v}
            type="button"
            className={`btn sm ${view === v ? "primary" : "ghost"}`.trim()}
            onClick={() => setView(v)}
          >
            {v === "feed" ? tx("Feed", "الخلاصة") : tx("Calendar", "التقويم")}
          </button>
        ))}
      </div>

      {view === "feed" && <ScheduledPanel refreshKey={scheduledRefresh} />}

      {view === "calendar" && <ContentCalendar refreshKey={scheduledRefresh} />}

      {view === "feed" && (
      <div className="social-grid">
        {/* ── Column 1: Feed ─────────────────────────────────────────── */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            borderInlineEnd: "1px solid var(--line-soft)",
            minHeight: 0,
          }}
        >
          <div
            style={{
              padding: "10px 16px",
              borderBottom: "1px solid var(--line-soft)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <span
              className="mono muted"
              style={{ fontSize: 11, letterSpacing: 0.06, textTransform: "uppercase" }}
            >
              {tx("Feed", "الموجز")} · {PLATFORM_LABEL[platform]}
            </span>
            {platform === "facebook" && fbConnected && fbPageName && (
              <span
                className="mono"
                style={{
                  fontSize: 11,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "2px 8px",
                  borderRadius: 999,
                  background: "var(--ok-soft, oklch(0.92 0.08 150 / 0.18))",
                  color: "var(--ok)",
                  border: "1px solid var(--line-soft)",
                }}
                title={tx("Live data", "بيانات حيّة")}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: "50%",
                    background: "var(--ok)",
                    display: "inline-block",
                  }}
                />
                {tx(`Connected · ${fbPageName}`, `متصل · ${fbPageName}`)}
              </span>
            )}
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
              <span className="mono muted" style={{ fontSize: 11 }}>
                {feedPending ? tx("loading…", "تحميل…") : `${feed.length} ${tx("posts", "منشور")}`}
              </span>
              <LayoutToggle value={feedLayout} onChange={chooseFeedLayout} tx={tx} />
            </span>
          </div>
          {platform === "facebook" && (
            <div
              style={{
                padding: "8px 16px",
                borderBottom: "1px solid var(--line-soft)",
                fontSize: 11.5,
                color: fbConnected || fbFeed === "checking" ? "var(--ink-2)" : "var(--ink-3)",
                background: fbConnected || fbFeed === "checking" ? "var(--bg-1)" : "var(--bg-2)",
              }}
            >
              {fbFeed === "checking"
                ? tx("Checking your Facebook connection…", "جارٍ التحقق من ربط فيسبوك…")
                : fbFeed === "status-error"
                  ? tx("Couldn't check the Facebook connection", "تعذّر التحقق من ربط فيسبوك")
                  : fbConnected
                    ? tx(
                        `Showing real posts from ${fbPageName ?? "your page"} on Facebook`,
                        `منشورات حقيقية من ${fbPageName ?? "صفحتك"} على فيسبوك`,
                      )
                    : tx(
                        "Facebook isn't connected — connect it in Settings → Integrations",
                        "فيسبوك غير مرتبط — اربطه من الإعدادات ← التكاملات",
                      )}
              {liveFbQ.loading && (
                <span className="mono muted" style={{ marginInlineStart: 8 }}>
                  · {tx("loading…", "تحميل…")}
                </span>
              )}
              {(liveFbQ.error || (fbFeed === "status-error" && zernioStatusQ.error)) && (
                <span style={{ color: "var(--bad)", marginInlineStart: 8 }}>
                  · {liveFbQ.error ?? zernioStatusQ.error}
                </span>
              )}
            </div>
          )}
          {(platform === "facebook" || platform === "instagram") && (
            <ImportBanner
              status={importQ.data?.[platform]}
              platformLabel={PLATFORM_LABEL[platform]}
              postsShown={feed.length}
              tx={tx}
            />
          )}
          <div
            style={{
              flex: 1,
              overflowY: "auto",
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            {feedPending &&
            feed.length === 0 ? (
              <div
                aria-label={tx("Loading posts", "جارٍ تحميل المنشورات")}
                style={{ display: "flex", flexDirection: "column", gap: 12 }}
              >
                {Array.from({ length: 3 }).map((_, i) => (
                  <PostCardSkeleton key={i} />
                ))}
              </div>
            ) : null}
            {!feedPending &&
              feed.length === 0 && (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 8,
                    padding: "48px 16px",
                    textAlign: "center",
                    color: "var(--ink-3)",
                  }}
                >
                  <div style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-2)" }}>
                    {currentFeed === "status-error"
                      ? tx("Couldn't check your connections", "تعذّر التحقق من الربط")
                      : currentFeed === "posts-error"
                        ? tx("Couldn't load posts", "تعذّر تحميل المنشورات")
                        : platform === "facebook" && !fbConnected
                      ? tx("Facebook isn't connected yet", "فيسبوك غير مرتبط")
                      : platform === "facebook" && fbImporting
                        ? tx("Importing your Facebook posts…", "جارٍ استيراد منشورات فيسبوك…")
                      : platform === "facebook"
                        ? tx("No posts on this page yet", "لا توجد منشورات على هذه الصفحة")
                        : platform === "instagram" && !igConnected
                          ? tx("Instagram isn't connected yet", "إنستغرام غير مرتبط")
                          : platform === "instagram" && igImporting
                            ? tx("Importing your Instagram posts…", "جارٍ استيراد منشورات إنستغرام…")
                          : platform === "instagram"
                            ? tx("No posts on this account yet", "لا توجد منشورات على هذا الحساب")
                            : tx("TikTok coming soon", "تيك توك قريبًا")}
                  </div>
                  <div className="mono" style={{ fontSize: 11 }}>
                    {currentFeed === "status-error" || currentFeed === "posts-error"
                      ? tx("Refresh the page to try again.", "حدّث الصفحة للمحاولة مجددًا.")
                      : platform === "facebook" && !fbConnected
                      ? tx(
                          "Settings → Integrations → Connect Facebook",
                          "الإعدادات ← التكاملات ← اربط فيسبوك",
                        )
                      : platform === "instagram" && !igConnected
                        ? tx(
                            "Connect Facebook in Settings — Instagram links automatically.",
                            "اربط فيسبوك من الإعدادات — يُربط إنستغرام تلقائيًا.",
                          )
                        : platform === "tiktok"
                          ? tx("We'll add live feeds for this channel.", "سنضيف الموجز الحي قريبًا.")
                          : (platform === "facebook" && fbImporting) ||
                              (platform === "instagram" && igImporting)
                            ? tx("They'll appear here automatically.", "ستظهر هنا تلقائيًا.")
                            : tx("Publish a post to see it here.", "انشر منشورًا ليظهر هنا.")}
                  </div>
                </div>
              )}
            {!(
              feedPending &&
              feed.length === 0
            ) &&
              (feedLayout === "grid" ? (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fill, minmax(132px, 1fr))",
                    gap: 10,
                  }}
                >
                  {feed.map(renderPost)}
                </div>
              ) : (
                feed.map(renderPost)
              ))}
          </div>
        </div>

        {/* ── Column 2: Detail + comments ────────────────────────────── */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
            background: "var(--bg)",
          }}
        >
          {selected ? (
            <>
              <div
                style={{
                  padding: "14px 18px",
                  borderBottom: "1px solid var(--line-soft)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <PlatformMark platform={selected.platform} size={16} />
                  <span style={{ fontWeight: 600, fontSize: 14 }}>
                    {selected.author}
                  </span>
                  {selected.authorVerified && (
                    <span style={{ color: "var(--accent)", display: "inline-flex" }}>
                      <IconCheckCircle w={13} />
                    </span>
                  )}
                  <span className="mono muted" style={{ fontSize: 11 }}>
                    {selected.authorHandle} · {selected.postedAt}
                  </span>
                </div>
              </div>

              {/* The post in full, then its comments, in one scrolling column.
                  The feed only shows small squares, so this is where the whole
                  picture is seen. */}
              <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
              <div
                style={{
                  padding: "14px 18px",
                  borderBottom: "1px solid var(--line-soft)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <PostDetailMedia key={selected.id} picture={liveMediaMap[selected.id]} tx={tx} />
                <div
                  style={{
                    fontSize: 13.5,
                    lineHeight: 1.55,
                    color: "var(--ink-1)",
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                    // A long caption scrolls inside its own box, so it cannot
                    // push the comments a whole screen further down.
                    maxHeight: "22vh",
                    overflowY: "auto",
                    paddingInlineEnd: 6,
                  }}
                >
                  {isAr && selected.bodyAr ? selected.bodyAr : selected.body}
                </div>
                <PostStats
                  post={selected}
                  comments={sortedComments.length || selected.commentCount || 0}
                  tx={tx}
                />
              </div>

              <div
                style={{
                  padding: "10px 18px",
                  borderBottom: "1px solid var(--line-soft)",
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  // Stays in view while the comments scroll under it.
                  position: "sticky",
                  top: 0,
                  zIndex: 1,
                  background: "var(--bg)",
                }}
              >
                <span style={{ fontSize: 13, fontWeight: 500 }}>
                  {sortedComments.length}{" "}
                  <span className="muted" style={{ fontWeight: 400 }}>
                    {tx("comments", "تعليقات")}
                  </span>
                </span>
                <span style={{ marginInlineStart: "auto", display: "flex", gap: 4 }}>
                  <button
                    type="button"
                    className={`btn sm ${sortMode === "top" ? "" : "ghost"}`.trim()}
                    onClick={() => setSortMode("top")}
                  >
                    {tx("Most liked", "الأكثر إعجاباً")}
                  </button>
                  <button
                    type="button"
                    className={`btn sm ${sortMode === "new" ? "" : "ghost"}`.trim()}
                    onClick={() => setSortMode("new")}
                  >
                    {tx("Newest", "الأحدث")}
                  </button>
                </span>
              </div>

              <div
                style={{
                  padding: "12px 18px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                }}
              >
                {selectedIsLive && !commentsAreFresh ? (
                  <div
                    aria-label={tx("Loading comments", "جارٍ تحميل التعليقات")}
                    style={{ display: "flex", flexDirection: "column", gap: 12 }}
                  >
                    {Array.from({ length: 3 }).map((_, i) => (
                      <CommentSkeleton key={i} />
                    ))}
                  </div>
                ) : null}
                {!(selectedIsLive && !commentsAreFresh) && sortedComments.map((c) => {
                  const cBody = isAr && c.bodyAr ? c.bodyAr : c.body;
                  const isReply = replyIds.has(c.id);
                  return (
                    <div
                      key={c.id}
                      data-reply={isReply ? "true" : undefined}
                      style={{
                        display: "flex",
                        gap: 10,
                        alignItems: "flex-start",
                        // A reply is indented under its comment, with a rule
                        // down the side tying it to the thread.
                        ...(isReply
                          ? {
                              marginInlineStart: 14,
                              paddingInlineStart: 18,
                              borderInlineStart: "2px solid var(--line-soft)",
                            }
                          : null),
                      }}
                    >
                      <Avatar name={c.author} src={c.authorAvatar} color="200" size="sm" />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                            flexWrap: "wrap",
                          }}
                        >
                          <span style={{ fontWeight: 600, fontSize: 13 }}>
                            {c.author}
                          </span>
                          <span
                            className="mono muted"
                            style={{ fontSize: 11 }}
                          >
                            {c.authorHandle}
                          </span>
                          <span
                            className="mono muted"
                            style={{ fontSize: 11 }}
                          >
                            · {c.at}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: 13,
                            lineHeight: 1.5,
                            marginTop: 2,
                            color: "var(--ink-1)",
                            whiteSpace: "pre-wrap",
                          }}
                        >
                          {cBody}
                        </div>
                        <div
                          style={{
                            marginTop: 4,
                            display: "flex",
                            alignItems: "center",
                            gap: 10,
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => toggleLike(c.id)}
                            className="like-btn"
                            data-liked={c.liked ? "true" : "false"}
                            style={{
                              background: "transparent",
                              border: 0,
                              padding: 0,
                              cursor: "pointer",
                              color: c.liked
                                ? "var(--bad)"
                                : "var(--ink-3)",
                              fontFamily: "var(--font-mono)",
                              fontSize: 11,
                              display: "inline-flex",
                              gap: 4,
                              alignItems: "center",
                            }}
                          >
                            <span>{c.liked ? "❤" : "❤︎"}</span>
                            <span>{c.likes}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (
                                window.confirm(
                                  tx(
                                    "Delete this comment?",
                                    "حذف هذا التعليق؟",
                                  ),
                                )
                              ) {
                                deleteComment(c);
                              }
                            }}
                            className="like-btn"
                            disabled={zernioDeleteMut.loading}
                            style={{
                              background: "transparent",
                              border: 0,
                              padding: 0,
                              cursor: "pointer",
                              color: "var(--bad)",
                              fontFamily: "var(--font-mono)",
                              fontSize: 11,
                            }}
                          >
                            {tx("Delete", "حذف")}
                          </button>
                          <button
                            type="button"
                            onClick={() => setReplyTo(c)}
                            className="like-btn"
                            style={{
                              background: "transparent",
                              border: 0,
                              padding: 0,
                              cursor: "pointer",
                              color: replyTo?.id === c.id ? "var(--accent)" : "var(--ink-3)",
                              fontFamily: "var(--font-mono)",
                              fontSize: 11,
                              fontWeight: replyTo?.id === c.id ? 600 : 400,
                            }}
                          >
                            {tx("Reply", "رد")}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
                {sortedComments.length === 0 && (!selectedIsLive || commentsAreFresh) && (
                  <div
                    className="mono muted"
                    style={{ fontSize: 12, padding: 12 }}
                  >
                    {tx("No comments yet.", "لا توجد تعليقات بعد.")}
                  </div>
                )}
              </div>
              </div>

              <div
                style={{
                  padding: "8px 14px",
                  borderTop: "1px solid var(--line-soft)",
                  background: "var(--bg-1)",
                }}
              >
                <div
                  style={{
                    border: "1px solid var(--line)",
                    borderRadius: 12,
                    background: "var(--bg)",
                    padding: "6px 8px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  {replyTo && (
                    <div
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        alignSelf: "flex-start",
                        padding: "3px 8px",
                        borderRadius: 999,
                        background: "var(--accent-soft)",
                        border: "1px solid var(--accent-ring)",
                      }}
                    >
                      <span className="mono" style={{ fontSize: 11, color: "var(--ink-2)" }}>
                        {tx("Replying to", "الرد على")}{" "}
                        <strong style={{ color: "var(--ink-1)" }}>{replyTo.author}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => setReplyTo(null)}
                        aria-label={tx("Cancel reply", "إلغاء الرد")}
                        style={{
                          background: "transparent",
                          border: 0,
                          padding: 0,
                          cursor: "pointer",
                          color: "var(--ink-3)",
                          fontSize: 13,
                          lineHeight: 1,
                        }}
                      >
                        ×
                      </button>
                    </div>
                  )}
                  {/* Single compact row: avatar + field + icon send. "Posting
                      as" lives in the placeholder; the reply chip above has
                      its own dismiss, so no separate Clear row. */}
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <Avatar
                      name={user?.name ?? "You"}
                      color={user?.color ?? "150"}
                      size="sm"
                    />
                    <textarea
                      value={draft}
                      onChange={(e) => {
                        setDraft(e.target.value);
                        if (composerError) setComposerError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                          e.preventDefault();
                          submitComment();
                        }
                      }}
                      rows={1}
                      placeholder={
                        replyTo
                          ? tx(`Reply as ${user?.name ?? "you"}…`, `رد بصفتك ${user?.name ?? "أنت"}…`)
                          : tx(
                              `Comment as ${user?.name ?? "you"}…`,
                              `علّق بصفتك ${user?.name ?? "أنت"}…`,
                            )
                      }
                      style={{
                        flex: 1,
                        minHeight: 22,
                        maxHeight: 96,
                        resize: "none",
                        border: 0,
                        outline: 0,
                        background: "transparent",
                        color: "inherit",
                        fontSize: 13.5,
                        fontFamily: "inherit",
                        lineHeight: 1.5,
                      }}
                    />
                    <button
                      type="button"
                      className="btn primary icon sm"
                      onClick={submitComment}
                      disabled={draft.trim().length === 0}
                      aria-label={tx("Post comment", "نشر التعليق")}
                      title={tx("Post comment (Ctrl+Enter)", "نشر التعليق (Ctrl+Enter)")}
                    >
                      <IconSend w={14} />
                    </button>
                  </div>
                  {composerError && (
                    <div style={{ fontSize: 11.5, color: "var(--bad)", paddingInlineStart: 34 }}>
                      {composerError}
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div
              style={{
                display: "grid",
                placeItems: "center",
                padding: 24,
                color: "var(--ink-3)",
                fontSize: 13,
              }}
            >
              <span>{feedPending ? tx("Loading…", "جارٍ التحميل…") : tx("Select a post", "اختر منشورًا")}</span>
            </div>
          )}
        </div>

        {/* ── Column 3: Insights ─────────────────────────────────────── */}
        <aside
          className="insights-panel"
          style={{
            borderInlineStart: "1px solid var(--line-soft)",
            background: "var(--bg-1)",
            overflowY: "auto",
            flexDirection: "column",
            padding: 18,
            gap: 18,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
            }}
          >
            <PlatformMark platform={platform} size={18} />
            <h3
              style={{
                margin: 0,
                fontSize: 14,
                fontWeight: 600,
              }}
            >
              {PLATFORM_LABEL[platform]} {tx("insights", "إحصاءات")}
            </h3>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 8,
            }}
          >
            <div
              style={{
                border: "1px solid var(--line-soft)",
                borderRadius: 10,
                padding: 12,
                background: "var(--bg)",
              }}
            >
              <div
                className="mono muted"
                style={{
                  fontSize: 10,
                  textTransform: "uppercase",
                  letterSpacing: 0.06,
                }}
              >
                {tx("Posts", "منشورات")}
              </div>
              <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4 }}>
                {insights.posts}
              </div>
            </div>
            <div
              style={{
                border: "1px solid var(--line-soft)",
                borderRadius: 10,
                padding: 12,
                background: "var(--bg)",
              }}
            >
              <div
                className="mono muted"
                style={{
                  fontSize: 10,
                  textTransform: "uppercase",
                  letterSpacing: 0.06,
                }}
              >
                {tx("Likes", "إعجابات")}
              </div>
              <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4 }}>
                {formatCount(insights.likes)}
              </div>
            </div>
            <div
              style={{
                border: "1px solid var(--line-soft)",
                borderRadius: 10,
                padding: 12,
                background: "var(--bg)",
                gridColumn: insights.views ? "auto" : "1 / -1",
              }}
            >
              <div
                className="mono muted"
                style={{
                  fontSize: 10,
                  textTransform: "uppercase",
                  letterSpacing: 0.06,
                }}
              >
                {tx("Comments", "تعليقات")}
              </div>
              <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4 }}>
                {formatCount(insights.comments)}
              </div>
            </div>
            {/* Only where the platform actually reports them. Facebook returns
                zeros for a page whose insights we cannot read, and an empty
                Views tile would look like a failure rather than an absence. */}
            {!!insights.views && (
              <Stat label={tx("Views", "مشاهدات")} value={formatCount(insights.views)} />
            )}
            {!!insights.reach && (
              <Stat label={tx("Reached", "الوصول")} value={formatCount(insights.reach)} />
            )}
          </div>

          {insights.topPost && (
            <div
              style={{
                border: "1px solid var(--accent-ring)",
                background: "var(--accent-soft)",
                borderRadius: 10,
                padding: 12,
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div
                className="mono"
                style={{
                  fontSize: 10,
                  textTransform: "uppercase",
                  letterSpacing: 0.06,
                  color: "var(--accent)",
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <IconStar w={11} />
                {tx("Top post", "أفضل منشور")}
              </div>
              <div
                style={{
                  fontSize: 13,
                  color: "var(--ink-1)",
                  lineHeight: 1.4,
                  display: "-webkit-box",
                  WebkitLineClamp: 3,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden",
                }}
              >
                {isAr && insights.topPost.bodyAr
                  ? insights.topPost.bodyAr
                  : insights.topPost.body}
              </div>
              <div
                className="mono muted"
                style={{
                  fontSize: 11,
                  display: "flex",
                  gap: 10,
                }}
              >
                <span>❤︎ {formatCount(insights.topPost.likes)}</span>
                <span>↗ {formatCount(insights.topPost.shares)}</span>
                <span>💬 {formatCount(insights.topPost.commentCount ?? insights.topPost.comments.length)}</span>
              </div>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => selectPost(insights.topPost!.id)}
                style={{ marginTop: 4, alignSelf: "flex-start" }}
              >
                {tx("Open", "فتح")}
                <IconChev w={11} />
              </button>
            </div>
          )}

          <div>
            <div
              className="mono muted"
              style={{
                fontSize: 10,
                textTransform: "uppercase",
                letterSpacing: 0.06,
                marginBottom: 8,
              }}
            >
              {tx("Quick actions", "إجراءات سريعة")}
            </div>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <button className="btn ghost sm" type="button">
                <IconHand w={12} />
                {tx("Auto-reply with AI", "رد تلقائي بالذكاء")}
              </button>
              <button className="btn ghost sm" type="button">
                <IconBolt w={12} />
                {tx("Boost post", "تعزيز المنشور")}
              </button>
              <button className="btn ghost sm" type="button">
                <IconStar w={12} />
                {tx("Save for later", "حفظ لاحقاً")}
              </button>
            </div>
          </div>
        </aside>
      </div>
      )}

      <style>{`
        .post-card { transition: transform .12s ease, border-color .12s ease, background .12s ease; }
        .post-card:hover { transform: translateY(-1px); border-color: var(--line); }
        .post-card[data-active="true"] { box-shadow: 0 0 0 1px var(--accent-ring) inset; }
        .post-tile { transition: transform .12s ease, border-color .12s ease; }
        .post-tile:hover { transform: translateY(-1px); border-color: var(--line); }
        .post-tile[data-active="true"] { outline: 2px solid var(--accent); outline-offset: 2px; }
        .post-card:focus-visible, .post-tile:focus-visible { outline: 2px solid var(--accent-ring); outline-offset: 2px; }
        .like-btn:hover { color: var(--ink) !important; }
        @media (max-width: 1023.98px) {
          .insights-panel { display: none; }
        }
      `}</style>

      <PostWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onPosted={() => {
          refetchFeeds();
        }}
      />

      <ComposeModal
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        onPosted={() => {
          if (isFbLive) liveFbQ.refetch();
          setScheduledRefresh((n) => n + 1);
        }}
      />
    </div>
  );
}

const Social = memo(SocialImpl);
export default Social;
