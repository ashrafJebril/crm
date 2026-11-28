import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PostDetailMedia, PostRow, PostTile } from "./FeedViews";
import { makeTx } from "@/lib/tx";
import type { SocialPost } from "@/lib/types";

const tx = makeTx("en");
const post: SocialPost = {
  id: "p1",
  platform: "facebook",
  author: "Page",
  authorHandle: "@page",
  body: "Hello",
  postedAt: "6h",
  likes: 4,
  shares: 1,
  commentCount: 3,
  views: null,
  comments: [],
};
const item = { post, body: "Hello", comments: 3, active: false, onSelect: () => {}, tx };

describe("PostRow", () => {
  it("uses the small picture, and shows the caption and counts", () => {
    const html = renderToStaticMarkup(
      <PostRow {...item} picture={{ thumb: "https://cdn/t.jpg", full: "https://cdn/f.jpg" }} />,
    );
    expect(html).toContain('src="https://cdn/t.jpg"');
    expect(html).toContain("Hello");
    expect(html).toContain('title="Comments"');
    // No views figure: insights have not synced, so nothing is claimed.
    expect(html).not.toContain('title="Views"');
  });

  it("gives a text-only post the full width, with no picture box", () => {
    expect(renderToStaticMarkup(<PostRow {...item} />)).not.toContain("<img");
  });
});

describe("PostTile", () => {
  it("uses the full-size picture and marks an album", () => {
    const html = renderToStaticMarkup(
      <PostTile {...item} picture={{ thumb: "https://cdn/t.jpg", full: "https://cdn/f.jpg", count: 3 }} />,
    );
    expect(html).toContain('src="https://cdn/f.jpg"');
    expect(html).toContain("1 / 3");
  });

  it("shows the caption as the tile for a text-only post", () => {
    const html = renderToStaticMarkup(<PostTile {...item} />);
    expect(html).not.toContain("<img");
    expect(html).toContain("Hello");
  });
});

describe("PostDetailMedia", () => {
  it("shows the whole picture, uncropped, at full size", () => {
    const html = renderToStaticMarkup(
      <PostDetailMedia picture={{ thumb: "https://cdn/t.jpg", full: "https://cdn/f.jpg" }} tx={tx} />,
    );
    expect(html).toContain('src="https://cdn/f.jpg"');
    expect(html).toContain("object-fit:contain");
  });

  it("renders nothing for a post with no picture", () => {
    expect(renderToStaticMarkup(<PostDetailMedia tx={tx} />)).toBe("");
  });
});
