import { postMedia } from "./post-media";

describe("postMedia", () => {
  it("shows a photo post large from the media itself, not the thumbnail", () => {
    const m = postMedia({
      thumbnailUrl: "https://cdn/thumb.jpg",
      mediaItems: [{ url: "https://cdn/full.jpg" }],
      mediaType: "image",
    });
    expect(m.fullMediaUrl).toBe("https://cdn/full.jpg");
    expect(m.mediaUrl).toBe("https://cdn/thumb.jpg");
    expect(m.isVideo).toBe(false);
  });

  it("keeps the thumbnail for a video, whose media URL is not a picture", () => {
    const m = postMedia({
      thumbnailUrl: "https://cdn/poster.jpg",
      mediaItems: [{ url: "https://cdn/clip.mp4" }],
      mediaType: "VIDEO",
    });
    expect(m.fullMediaUrl).toBe("https://cdn/poster.jpg");
    expect(m.isVideo).toBe(true);
  });

  it("spots a video by its file name when no type is given", () => {
    const m = postMedia({ thumbnailUrl: "https://cdn/p.jpg", mediaUrls: ["https://cdn/a.MP4?x=1"] });
    expect(m.isVideo).toBe(true);
    expect(m.fullMediaUrl).toBe("https://cdn/p.jpg");
  });

  it("falls back to whichever picture exists", () => {
    expect(postMedia({ thumbnailUrl: "https://cdn/t.jpg" }).fullMediaUrl).toBe("https://cdn/t.jpg");
    expect(postMedia({ mediaUrls: ["https://cdn/f.jpg"] }).mediaUrl).toBe("https://cdn/f.jpg");
    expect(postMedia({})).toEqual({ mediaUrl: null, fullMediaUrl: null, isVideo: false, mediaCount: 0 });
  });

  it("counts the pictures in an album", () => {
    const m = postMedia({ mediaItems: [{ url: "a.jpg" }, { url: "b.jpg" }, { url: "c.jpg" }] });
    expect(m.mediaCount).toBe(3);
  });
});
