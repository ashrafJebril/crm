import { attachmentBody, isRehostable, mapDmMessage, mapWaMedia, mediaHint, UNSUPPORTED_BODY } from "./meta-attachments";

const CDN = "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1&signature=x";

describe("mapDmMessage (Messenger / Instagram webhook fixtures)", () => {
  it("image only → [image]", () => {
    const r = mapDmMessage({ mid: "m1", attachments: [{ type: "image", payload: { url: CDN } }] });
    expect(r.body).toBe("[image]");
    expect(r.attachments).toEqual([
      { type: "image", url: CDN, mediaId: null, mime: null, title: null, caption: null, link: null, thumbnail: null, raw: { type: "image", payload: { url: CDN } } },
    ]);
  });

  it("Messenger sticker (image with sticker_id) → sticker", () => {
    const r = mapDmMessage({ mid: "m", sticker_id: 369239263222822, attachments: [{ type: "image", payload: { url: CDN, sticker_id: 369239263222822 } }] });
    expect(r.attachments[0].type).toBe("sticker");
    expect(r.body).toBe("[sticker]");
  });

  it("text with an attachment keeps the text as body", () => {
    const r = mapDmMessage({ mid: "m", text: "كم سعر هاد؟", attachments: [{ type: "image", payload: { url: CDN } }] });
    expect(r.body).toBe("كم سعر هاد؟");
    expect(r.attachments).toHaveLength(1);
  });

  it("ig_reel share → caption, reel id, link", () => {
    const att = { type: "ig_reel", payload: { reel_video_id: "1789", title: "فستان J12 متوفر بكل المقاسات", url: "https://scontent.cdninstagram.com/v/reel.mp4" } };
    const r = mapDmMessage({ mid: "m", attachments: [att] });
    expect(r.body).toBe("[reel] فستان J12 متوفر بكل المقاسات");
    expect(r.attachments[0]).toMatchObject({ type: "ig_reel", caption: "فستان J12 متوفر بكل المقاسات", url: att.payload.url, link: att.payload.url, raw: att });
  });

  it("Facebook reel → reel", () => {
    const r = mapDmMessage({ mid: "m", attachments: [{ type: "reel", payload: { reel_video_id: "9", url: "https://video.xx.fbcdn.net/r.mp4" } }] });
    expect(r.attachments[0].type).toBe("reel");
    expect(r.body).toBe("[reel]");
  });

  it("ig_post share → [post] caption, thumbnail", () => {
    const att = { type: "ig_post", payload: { ig_post_media_id: "1801", title: "New collection", url: "https://scontent.cdninstagram.com/p.jpg" } };
    const r = mapDmMessage({ mid: "m", attachments: [att] });
    expect(r.body).toBe("[post] New collection");
    expect(r.attachments[0]).toMatchObject({ type: "ig_post", thumbnail: att.payload.url, title: "New collection" });
  });

  it("story mention", () => {
    const r = mapDmMessage({ mid: "m", attachments: [{ type: "story_mention", payload: { url: CDN } }] });
    expect(r.body).toBe("[story_mention]");
    expect(r.attachments[0]).toMatchObject({ type: "story_mention", url: CDN, link: CDN });
  });

  it("story reply → reply text as body + story_reply card", () => {
    const r = mapDmMessage({ mid: "m", text: "بدي هاد", reply_to: { story: { id: "1790", url: CDN } } });
    expect(r.body).toBe("بدي هاد");
    expect(r.attachments).toEqual([expect.objectContaining({ type: "story_reply", url: CDN, title: "1790" })]);
  });

  it("is_unsupported → unsupported with a readable body", () => {
    const r = mapDmMessage({ mid: "m", is_unsupported: true });
    expect(r.body).toBe(UNSUPPORTED_BODY);
    expect(r.attachments).toEqual([expect.objectContaining({ type: "unsupported", raw: { is_unsupported: true } })]);
  });

  it("share and fallback carry a link; template a title; location a map link", () => {
    expect(mapDmMessage({ mid: "m", attachments: [{ type: "share", payload: { url: "https://www.instagram.com/p/x" } }] }).body).toBe(
      "[share] https://www.instagram.com/p/x",
    );
    const fb = mapDmMessage({ mid: "m", attachments: [{ type: "fallback", title: "Tkana", url: "https://tkana.com" }] });
    expect(fb.attachments[0]).toMatchObject({ type: "fallback", title: "Tkana", link: "https://tkana.com" });
    const tpl = mapDmMessage({ mid: "m", attachments: [{ type: "template", payload: { template_type: "generic", generic: { elements: [{ title: "Offer" }] } } }] });
    expect(tpl.body).toBe("[template] Offer");
    const loc = mapDmMessage({ mid: "m", attachments: [{ type: "location", payload: { coordinates: { lat: 31.9, long: 35.9 } } }] });
    expect(loc.attachments[0].link).toBe("https://maps.google.com/?q=31.9,35.9");
  });

  it("an unknown type is kept as unsupported", () => {
    const r = mapDmMessage({ mid: "m", attachments: [{ type: "like_heart" }] });
    expect(r.attachments[0].type).toBe("unsupported");
    expect(r.body).toBe(UNSUPPORTED_BODY);
  });

  it("non-http urls are dropped", () => {
    const r = mapDmMessage({ mid: "m", attachments: [{ type: "image", payload: { url: "javascript:alert(1)" } }] });
    expect(r.attachments[0].url).toBeNull();
  });
});

describe("helpers", () => {
  it("rehostable media types", () => {
    expect(isRehostable({ type: "image", url: CDN })).toBe(true);
    expect(isRehostable({ type: "ig_reel", url: CDN })).toBe(true);
    expect(isRehostable({ type: "share", url: CDN })).toBe(false);
    expect(isRehostable({ type: "image", url: null })).toBe(false);
  });
  it("media hints", () => {
    expect(mediaHint("ig_reel")).toBe("video");
    expect(mediaHint("audio")).toBe("audio");
    expect(mediaHint("file")).toBe("file");
    expect(mediaHint("story_mention")).toBe("image");
  });
  it("attachmentBody without an attachment", () => {
    expect(attachmentBody(undefined)).toBe("[attachment]");
  });
  it("WhatsApp media", () => {
    expect(mapWaMedia("document", { id: "1", mime_type: "application/pdf", filename: "menu.pdf" })).toMatchObject({
      type: "file",
      mime: "application/pdf",
      title: "menu.pdf",
    });
    expect(mapWaMedia("image", { id: "2", caption: "هاد" })).toMatchObject({ type: "image", caption: "هاد" });
  });
});
