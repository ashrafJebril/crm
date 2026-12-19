import { describe, expect, it } from "vitest";
import { attachmentView, bodySegments, fileLabel, messageBodyView, opensInBrowser, placeholderKind, previewLabel, taggedBody } from "./messageMedia";

const en = (e: string) => e;
const ar = (_e: string, a: string) => a;

describe("placeholderKind", () => {
  it("recognises the stored media placeholders only", () => {
    expect(placeholderKind("[video]")).toBe("video");
    expect(placeholderKind(" [IMAGE] ")).toBe("image");
    expect(placeholderKind("[audio]")).toBe("audio");
    expect(placeholderKind("look [video]")).toBeNull();
    expect(placeholderKind("")).toBeNull();
    expect(placeholderKind(undefined)).toBeNull();
  });
});

describe("messageBodyView", () => {
  it("keeps ordinary text", () => {
    expect(messageBodyView("سلام عليكم", false, en)).toEqual({ text: "سلام عليكم" });
    expect(messageBodyView("caption", true, en)).toEqual({ text: "caption" });
  });

  it("hides the placeholder when the media renders", () => {
    expect(messageBodyView("[video]", true, en)).toEqual({ text: "" });
  });

  it("labels media that never saved, in both languages", () => {
    expect(messageBodyView("[video]", false, en).missing).toMatch(/Video couldn't be loaded/);
    expect(messageBodyView("[video]", false, ar).missing).toMatch(/تعذّر تحميل الفيديو/);
    expect(messageBodyView("[image]", false, en).missing).toMatch(/Image couldn't be loaded/);
  });
});

describe("content the provider does not hand over", () => {
  it("names an Instagram card instead of showing [template]", () => {
    expect(placeholderKind("[template]")).toBe("template");
    const view = messageBodyView("[template]", false, en);
    expect(view.text).toBe("");
    expect(view.missing).toMatch(/Interactive card/);
    expect(messageBodyView("[template]", false, ar).missing).toMatch(/بطاقة تفاعلية/);
  });

  it("names view-once media, and a shared post whose file never saved", () => {
    expect(messageBodyView("[ephemeral]", false, en).missing).toMatch(/View-once/);
    expect(messageBodyView("[share]", false, en).missing).toMatch(/Shared post couldn't be loaded/);
  });

  it("hides the [share] placeholder when the shared post renders", () => {
    expect(messageBodyView("[share]", true, en)).toEqual({ text: "" });
  });
});

describe("bodySegments", () => {
  it("splits a stored card into its words and buttons, in order", () => {
    expect(bodySegments("Welcome 🫡\n\nTap below\n🔘 Send link")).toEqual([
      { kind: "text", text: "Welcome 🫡\n\nTap below" },
      { kind: "button", label: "Send link", url: null },
    ]);
    expect(bodySegments("Here it is\n🔗 Full guide https://example.com/g?a=1")).toEqual([
      { kind: "text", text: "Here it is" },
      { kind: "button", label: "Full guide", url: "https://example.com/g?a=1" },
    ]);
  });

  it("uses the link itself as the label when the button has no title", () => {
    expect(bodySegments("🔗 https://example.com")).toEqual([
      { kind: "button", label: "https://example.com", url: "https://example.com" },
    ]);
  });

  it("leaves ordinary text alone", () => {
    expect(bodySegments("hello\nthere")).toBeNull();
    expect(bodySegments("a 🔘 in the middle")).toBeNull();
    expect(bodySegments("")).toBeNull();
    expect(bodySegments(undefined)).toBeNull();
  });
});

describe("previewLabel", () => {
  it("names a stored placeholder in the conversation list", () => {
    expect(previewLabel("[template]", en)).toBe("🧩 Interactive card");
    expect(previewLabel("[template]", ar)).toBe("🧩 بطاقة تفاعلية");
    expect(previewLabel("[image]", en)).toBe("📷 Photo");
    expect(previewLabel("[document]", en)).toBe("📎 File");
  });

  it("leaves ordinary text, and text that only mentions a placeholder, unchanged", () => {
    expect(previewLabel("مرحبا", en)).toBe("مرحبا");
    expect(previewLabel("see [template] here", en)).toBe("see [template] here");
    expect(previewLabel("", en)).toBe("");
    expect(previewLabel(undefined, en)).toBe("");
  });
});

describe("attachmentView", () => {
  it("plays video and audio, shows images, and treats the rest as files", () => {
    expect(attachmentView("Video/QuickTime")).toBe("video");
    expect(attachmentView("audio/ogg")).toBe("audio");
    expect(attachmentView("audio/mp4")).toBe("audio");
    expect(attachmentView("image/png")).toBe("image");
    expect(attachmentView("application/pdf")).toBe("file");
    expect(attachmentView("")).toBe("file");
    expect(attachmentView(undefined)).toBe("file");
  });
});

describe("fileLabel and opensInBrowser", () => {
  const tx = (en: string) => en;
  it("names common documents and opens only PDFs in the browser", () => {
    expect(fileLabel("application/pdf", tx)).toBe("PDF");
    expect(fileLabel("application/vnd.openxmlformats-officedocument.wordprocessingml.document", tx)).toBe("Word");
    expect(fileLabel("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", tx)).toBe("Excel");
    expect(fileLabel("application/zip", tx)).toBe("File");
    expect(opensInBrowser("application/pdf")).toBe(true);
    expect(opensInBrowser("application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe(false);
  });
});

describe("placeholderKind aliases", () => {
  it("reads Zernio's document and sticker kinds", () => {
    expect(placeholderKind("[document]")).toBe("file");
    expect(placeholderKind("[sticker]")).toBe("image");
  });
});

describe("parity:meta tagged bodies", () => {
  it("placeholderKind folds Meta tags into the older kinds", () => {
    expect(placeholderKind("[reel]")).toBe("share");
    expect(placeholderKind("[post]")).toBe("share");
    expect(placeholderKind("[story_mention]")).toBe("image");
    expect(placeholderKind("[unsupported]")).toBeNull();
  });
  it("reads a tag and the words after it", () => {
    expect(taggedBody("[reel] فستان J12")).toEqual({ kind: "reel", rest: "فستان J12" });
    expect(taggedBody("[post]")).toEqual({ kind: "post", rest: "" });
    expect(taggedBody("[sticker]")).toEqual({ kind: "image", rest: "" });
    expect(taggedBody("hello [reel]")).toBeNull();
    expect(placeholderKind("[story_mention]")).toBe("image");
    expect(placeholderKind("[reel] caption")).toBeNull();
  });

  it("previews new kinds with their words, in both languages", () => {
    expect(previewLabel("[reel] فستان J12", en)).toBe("🎞️ Reel · فستان J12");
    expect(previewLabel("[reel] فستان J12", ar)).toBe("🎞️ ريل · فستان J12");
    expect(previewLabel("[post] New in", en)).toBe("🖼️ Post · New in");
    expect(previewLabel("[story_mention]", ar)).toBe("📣 أشار إليك في قصة");
    expect(previewLabel("[story_reply]", en)).toBe("💬 Replied to your story");
    expect(previewLabel("[unsupported] Meta did not share this content", en)).toBe("⚠️ Unsupported message");
    expect(previewLabel("[share] https://www.instagram.com/p/x", en)).toBe("🔗 Shared post · https://www.instagram.com/p/x");
  });

  it("the body hides behind attachment cards", () => {
    expect(messageBodyView("[reel] caption", true, en, true)).toEqual({ text: "" });
    expect(messageBodyView("[unsupported] Meta did not share", false, en, true)).toEqual({ text: "" });
    expect(messageBodyView("بكم هاد؟", false, en, true)).toEqual({ text: "بكم هاد؟" });
  });

  it("without cards: words stay, unsupported and missing stories are named", () => {
    expect(messageBodyView("[reel] caption", false, en)).toEqual({ text: "caption" });
    expect(messageBodyView("[unsupported] Meta did not share", false, ar).missing).toMatch(/رسالة غير مدعومة/);
    expect(messageBodyView("[story_mention]", false, en).missing).toMatch(/Mentioned you in a story/);
    expect(messageBodyView("[story_mention]", true, en)).toEqual({ text: "" });
  });
});
