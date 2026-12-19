import { describe, expect, it } from "vitest";
import { cardHeading, cardKind, mediaFamily, normalizeAttachments, openTarget, rawDetails, safeHref, unsupportedHint } from "./AttachmentCards.model";

const en = (e: string) => e;
const ar = (_e: string, a: string) => a;

const reel = {
  type: "ig_reel",
  url: "https://scontent.cdninstagram.com/v/reel.mp4",
  mediaId: "med_1",
  mime: "video/mp4",
  title: "فستان J12",
  caption: "فستان J12",
  link: "https://scontent.cdninstagram.com/v/reel.mp4",
  thumbnail: null,
  raw: { type: "ig_reel", payload: { reel_video_id: "1" } },
};

describe("normalizeAttachments", () => {
  it("keeps known shapes and drops junk", () => {
    const list = normalizeAttachments([reel, null, 5, { type: "weird", url: "javascript:alert(1)" }]);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ type: "ig_reel", mediaId: "med_1", caption: "فستان J12" });
    expect(list[1]).toMatchObject({ type: "unsupported", url: null });
    expect(normalizeAttachments(null)).toEqual([]);
    expect(normalizeAttachments({})).toEqual([]);
  });
  it("only http(s) links survive", () => {
    expect(safeHref("https://a.b")).toBe("https://a.b");
    expect(safeHref("data:text/html,x")).toBeNull();
  });
});

describe("cardKind / mediaFamily", () => {
  it.each([
    ["image", "media"],
    ["audio", "media"],
    ["file", "file"],
    ["sticker", "sticker"],
    ["ig_post", "post"],
    ["reel", "post"],
    ["story_mention", "story"],
    ["story_reply", "story"],
    ["share", "link"],
    ["template", "link"],
    ["fallback", "link"],
    ["unsupported", "unsupported"],
  ] as const)("%s → %s", (type, kind) => {
    expect(cardKind({ type })).toBe(kind);
  });
  it("mime wins, then type", () => {
    expect(mediaFamily({ type: "image", mime: "video/mp4" })).toBe("video");
    expect(mediaFamily({ type: "ig_reel", mime: null })).toBe("video");
    expect(mediaFamily({ type: "audio", mime: null })).toBe("audio");
    expect(mediaFamily({ type: "story_mention", mime: null })).toBe("image");
  });
});

describe("openTarget", () => {
  it("names the platform", () => {
    const [a] = normalizeAttachments([reel]);
    expect(openTarget(a, en)).toEqual({ href: reel.link, label: "Open on Instagram" });
    expect(openTarget(a, ar)?.label).toBe("افتح على إنستغرام");
    const [fb] = normalizeAttachments([{ type: "reel", link: "https://www.facebook.com/reel/1" }]);
    expect(openTarget(fb, en)?.label).toBe("Open on Facebook");
    const [link] = normalizeAttachments([{ type: "fallback", link: "https://tkana.com" }]);
    expect(openTarget(link, en)?.label).toBe("Open link");
    const [none] = normalizeAttachments([{ type: "share" }]);
    expect(openTarget(none, en)).toBeNull();
  });
});

describe("labels", () => {
  it("headings read naturally in both languages", () => {
    const [m] = normalizeAttachments([{ type: "story_mention" }]);
    const [r] = normalizeAttachments([{ type: "story_reply" }]);
    expect(cardHeading(m, en)).toBe("📣 Mentioned you in a story");
    expect(cardHeading(r, ar)).toBe("💬 ردّ على قصتك");
    expect(unsupportedHint(ar)).toMatch(/ميتا لم ترسل/);
  });
  it("raw details are pretty JSON", () => {
    expect(rawDetails({ a: 1 })).toBe('{\n  "a": 1\n}');
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    expect(typeof rawDetails(cyc)).toBe("string");
  });
});
