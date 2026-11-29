import { useEffect, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { SocialPost } from "@/lib/types";
import {
  IconComment,
  IconEye,
  IconGrid,
  IconHeart,
  IconList,
  IconPlay,
  IconShare,
} from "@/icons";

/**
 * The Social feed's two layouts (a compact list and a picture grid) and the
 * full-size picture shown beside the selected post's comments.
 *
 * The feed itself only ever draws small squares, so a post's whole image lives
 * in the detail panel, at its own shape, instead of being cropped to a strip.
 */

export type FeedLayout = "list" | "grid";
type Tx = (en: string, ar: string) => string;

/** What the API knows about a post's picture. */
export interface PostPicture {
  /** Small, for a list row. */
  thumb?: string;
  /** Full size, for a grid tile or the detail panel. */
  full?: string;
  isVideo?: boolean;
  /** Pictures in the post; more than one means an album. */
  count?: number;
}

const LAYOUT_KEY = "social.feedLayout";

export function readFeedLayout(): FeedLayout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

export function saveFeedLayout(layout: FeedLayout) {
  try {
    localStorage.setItem(LAYOUT_KEY, layout);
  } catch {
    // Private mode: the choice just lasts for this visit.
  }
}

export function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

/**
 * Walks a list of candidate URLs, moving to the next when one fails to load.
 * `src` is undefined once every candidate has failed (or there were none).
 */
function usePicture(candidates: Array<string | undefined>) {
  const list = [...new Set(candidates.filter((u): u is string => !!u))];
  const key = list.join("\n");
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [key]);
  return { src: list[index], onError: () => setIndex((i) => i + 1) };
}

const chip: CSSProperties = {
  position: "absolute",
  background: "rgba(10, 10, 12, 0.72)",
  color: "#fff",
  fontFamily: "var(--font-mono)",
  fontSize: 10.5,
  lineHeight: 1,
  padding: "4px 7px",
  borderRadius: 999,
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
};

/** Album count and video mark, laid over a picture. */
function PictureBadges({ picture }: { picture: PostPicture }) {
  return (
    <>
      {(picture.count ?? 0) > 1 && (
        <span style={{ ...chip, top: 6, insetInlineEnd: 6 }}>1 / {picture.count}</span>
      )}
      {picture.isVideo && (
        <span
          style={{
            ...chip,
            padding: 0,
            width: 30,
            height: 30,
            justifyContent: "center",
            top: "50%",
            left: "50%",
            transform: "translate(-50%, -50%)",
          }}
        >
          <IconPlay w={12} fill="currentColor" />
        </span>
      )}
    </>
  );
}

interface StatsProps {
  post: SocialPost;
  comments: number;
  tx: Tx;
  style?: CSSProperties;
}

/** Likes, shares, comments, and (when the platform reports them) views. */
export function PostStats({ post, comments, tx, style }: StatsProps) {
  const item = (title: string, icon: ReactNode, n: number) => (
    <span title={title} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
      {icon}
      {formatCount(n)}
    </span>
  );
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 12,
        fontSize: 12,
        color: "var(--ink-2)",
        fontFamily: "var(--font-mono)",
        ...style,
      }}
    >
      {item(tx("Likes", "إعجابات"), <IconHeart w={13} />, post.likes)}
      {item(tx("Shares", "مشاركات"), <IconShare w={13} />, post.shares)}
      {item(tx("Comments", "تعليقات"), <IconComment w={13} />, comments)}
      {/* Hidden at 0: that means insights have not synced for the post yet,
          and "0 views" under a post that plainly had some would be a lie. */}
      {!!post.views && item(tx("Views", "مشاهدات"), <IconEye w={13} />, post.views)}
    </div>
  );
}

interface ItemProps {
  post: SocialPost;
  picture?: PostPicture;
  body: string;
  comments: number;
  active: boolean;
  onSelect: () => void;
  /** The pointer (or keyboard focus) arrived on, or left, this post. */
  onHover?: (hovering: boolean) => void;
  tx: Tx;
}

function selectable(active: boolean, onSelect: () => void, onHover?: (hovering: boolean) => void) {
  return {
    onPointerEnter: onHover && (() => onHover(true)),
    onPointerLeave: onHover && (() => onHover(false)),
    onFocus: onHover && (() => onHover(true)),
    onBlur: onHover && (() => onHover(false)),
    role: "button",
    tabIndex: 0,
    "aria-pressed": active,
    onClick: onSelect,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onSelect();
      }
    },
  } as const;
}

/** List layout: a small square picture beside two lines of caption. */
export function PostRow({ post, picture, body, comments, active, onSelect, onHover, tx }: ItemProps) {
  const pic = usePicture([picture?.thumb, picture?.full]);
  return (
    <div
      {...selectable(active, onSelect, onHover)}
      className="post-card"
      data-active={active ? "true" : "false"}
      style={{
        display: "grid",
        gridTemplateColumns: pic.src ? "96px minmax(0, 1fr)" : "minmax(0, 1fr)",
        gap: 12,
        padding: 10,
        border: `1px solid ${active ? "var(--accent-ring)" : "var(--line-soft)"}`,
        background: active ? "var(--accent-soft)" : "var(--bg-1)",
        borderRadius: 12,
        cursor: "pointer",
        textAlign: "start",
      }}
    >
      {pic.src && (
        <div
          style={{
            position: "relative",
            aspectRatio: "1 / 1",
            borderRadius: "var(--r-md)",
            overflow: "hidden",
            background: "var(--bg-2)",
          }}
        >
          <img
            src={pic.src}
            alt=""
            loading="lazy"
            onError={pic.onError}
            style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
          />
          {picture && <PictureBadges picture={picture} />}
        </div>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
        <div
          style={{
            fontSize: 13.5,
            lineHeight: 1.45,
            color: body ? "var(--ink-1)" : "var(--ink-3)",
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
            overflowWrap: "anywhere",
          }}
        >
          {body || tx("No caption", "بدون نص")}
        </div>
        <div
          style={{
            marginTop: "auto",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <PostStats post={post} comments={comments} tx={tx} />
          <span className="mono muted" style={{ fontSize: 11 }}>
            {post.postedAt}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Grid layout: a square tile, picture first, counts along the bottom. */
export function PostTile({ post, picture, body, comments, active, onSelect, onHover, tx }: ItemProps) {
  const pic = usePicture([picture?.full, picture?.thumb]);
  return (
    <div
      {...selectable(active, onSelect, onHover)}
      className="post-tile"
      data-active={active ? "true" : "false"}
      title={body || undefined}
      style={{
        position: "relative",
        aspectRatio: "1 / 1",
        borderRadius: "var(--r-md)",
        overflow: "hidden",
        background: "var(--bg-2)",
        border: "1px solid var(--line-soft)",
        cursor: "pointer",
      }}
    >
      {pic.src ? (
        <img
          src={pic.src}
          alt=""
          loading="lazy"
          onError={pic.onError}
          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
        />
      ) : (
        // A text-only post: the caption is the tile.
        <div
          style={{
            padding: "30px 10px 34px",
            fontSize: 12.5,
            lineHeight: 1.45,
            color: "var(--ink-1)",
            height: "100%",
            overflow: "hidden",
            overflowWrap: "anywhere",
          }}
        >
          {body || tx("No caption", "بدون نص")}
        </div>
      )}
      <span style={{ ...chip, top: 6, insetInlineStart: 6 }}>{post.postedAt}</span>
      {picture && pic.src && <PictureBadges picture={picture} />}
      <div
        style={{
          position: "absolute",
          insetInline: 0,
          bottom: 0,
          padding: "20px 8px 7px",
          background: "linear-gradient(transparent, rgba(0, 0, 0, 0.8))",
          display: "flex",
          gap: 10,
          color: "#fff",
          fontFamily: "var(--font-mono)",
          fontSize: 11,
        }}
      >
        <span title={tx("Likes", "إعجابات")} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
          <IconHeart w={12} />
          {formatCount(post.likes)}
        </span>
        <span title={tx("Comments", "تعليقات")} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
          <IconComment w={12} />
          {formatCount(comments)}
        </span>
      </div>
    </div>
  );
}

/**
 * The selected post's picture, whole and at full size.
 *
 * The image keeps its own shape inside a box of limited height; a blurred copy
 * of it fills whatever the image leaves empty, so a tall poster does not sit
 * between two black bars.
 */
export function PostDetailMedia({ picture, tx }: { picture?: PostPicture; tx: Tx }) {
  const pic = usePicture([picture?.full, picture?.thumb]);
  if (!picture || (!picture.full && !picture.thumb)) return null;
  if (!pic.src) {
    return (
      <div
        className="mono"
        style={{
          height: 96,
          borderRadius: "var(--r-md)",
          border: "1px dashed var(--line)",
          background: "var(--bg-1)",
          color: "var(--ink-3)",
          fontSize: 11.5,
          display: "grid",
          placeItems: "center",
        }}
      >
        {tx("Media unavailable", "الوسائط غير متاحة")}
      </div>
    );
  }
  return (
    <div
      style={{
        position: "relative",
        height: "min(340px, 38vh)",
        borderRadius: "var(--r-md)",
        overflow: "hidden",
        background: "var(--bg-2)",
        flex: "0 0 auto",
      }}
    >
      <img
        src={pic.src}
        alt=""
        aria-hidden
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
          filter: "blur(24px) brightness(0.55)",
          transform: "scale(1.2)",
        }}
      />
      <img
        src={pic.src}
        alt={tx("Post media", "وسائط المنشور")}
        onError={pic.onError}
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          objectFit: "contain",
          display: "block",
        }}
      />
      <PictureBadges picture={picture} />
    </div>
  );
}

/** List / Grid switch for the feed header. */
export function LayoutToggle({
  value,
  onChange,
  tx,
}: {
  value: FeedLayout;
  onChange: (next: FeedLayout) => void;
  tx: Tx;
}) {
  const option = (layout: FeedLayout, label: string, icon: ReactNode) => (
    <button
      type="button"
      aria-pressed={value === layout}
      title={label}
      aria-label={label}
      onClick={() => onChange(layout)}
      style={{
        border: 0,
        cursor: "pointer",
        padding: "4px 8px",
        display: "inline-flex",
        alignItems: "center",
        background: value === layout ? "var(--bg-3)" : "transparent",
        color: value === layout ? "var(--ink)" : "var(--ink-3)",
      }}
    >
      {icon}
    </button>
  );
  return (
    <span
      style={{
        display: "inline-flex",
        border: "1px solid var(--line)",
        borderRadius: "var(--r-sm)",
        overflow: "hidden",
      }}
    >
      {option("list", tx("List", "قائمة"), <IconList w={14} />)}
      {option("grid", tx("Grid", "شبكة"), <IconGrid w={14} />)}
    </span>
  );
}
