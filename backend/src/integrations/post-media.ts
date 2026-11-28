/**
 * Which picture a feed post should show, and at what size.
 *
 * Zernio gives a post a `thumbnailUrl` (small, made for tiles) and the media
 * itself in `mediaItems` / `mediaUrls`. The feed used the thumbnail for
 * everything, so a card 800px wide stretched a tile-sized image and looked
 * blurred. A list row or a calendar chip still wants the thumbnail; anything
 * shown large wants the media itself.
 *
 * A video is the exception: its media URL is a video file an <img> cannot
 * draw, so its only still picture is the thumbnail.
 */
export interface PostMediaSource {
  thumbnailUrl?: string;
  mediaItems?: Array<{ url?: string; type?: string }>;
  mediaUrls?: string[];
  mediaType?: string;
}

const VIDEO_FILE = /\.(mp4|mov|m4v|webm)(\?|#|$)/i;

export function postMedia(post: PostMediaSource) {
  const first = post.mediaItems?.[0]?.url ?? post.mediaUrls?.[0] ?? null;
  const kind = `${post.mediaType ?? ""} ${post.mediaItems?.[0]?.type ?? ""}`.toLowerCase();
  const isVideo = /video|reel/.test(kind) || (!!first && VIDEO_FILE.test(first));
  const thumb = post.thumbnailUrl ?? null;
  return {
    /** Small picture, for rows and chips. */
    mediaUrl: thumb ?? first,
    /** The picture at full size, for anything shown large. */
    fullMediaUrl: isVideo ? thumb : (first ?? thumb),
    isVideo,
    mediaCount: Math.max(post.mediaItems?.length ?? 0, post.mediaUrls?.length ?? 0),
  };
}
