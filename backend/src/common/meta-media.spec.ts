import { downloadMetaMedia, isMetaMediaUrl, rehostAttachments, rehostWhatsAppMedia, whatsappMediaInfo } from "./meta-media";
import type { MessageAttachment } from "./meta-attachments";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);

function res(body: Buffer | object, init: { status?: number; type?: string } = {}): Response {
  const isBuf = Buffer.isBuffer(body);
  return new Response(isBuf ? new Uint8Array(body as Buffer) : JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": init.type ?? (isBuf ? "image/jpeg" : "application/json") },
  });
}

const att = (over: Partial<MessageAttachment>): MessageAttachment => ({
  type: "image",
  url: null,
  mediaId: null,
  mime: null,
  title: null,
  caption: null,
  link: null,
  thumbnail: null,
  raw: {},
  ...over,
});

describe("isMetaMediaUrl", () => {
  it("allows Meta https hosts only", () => {
    expect(isMetaMediaUrl("https://scontent-fra5-1.xx.fbcdn.net/v/t1.jpg")).toBe(true);
    expect(isMetaMediaUrl("https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1")).toBe(true);
    expect(isMetaMediaUrl("https://scontent.cdninstagram.com/v/x.mp4")).toBe(true);
    expect(isMetaMediaUrl("http://scontent.xx.fbcdn.net/x.jpg")).toBe(false);
    expect(isMetaMediaUrl("https://evil.example.com/fbcdn.net")).toBe(false);
    expect(isMetaMediaUrl("https://169.254.169.254/latest")).toBe(false);
    expect(isMetaMediaUrl("https://user:pw@scontent.xx.fbcdn.net/x")).toBe(false);
    expect(isMetaMediaUrl(null)).toBe(false);
  });
});

describe("downloadMetaMedia", () => {
  it("returns bytes and type, sending the token when given", async () => {
    const fetchImpl = jest.fn(async () => res(JPEG));
    const out = await downloadMetaMedia("https://lookaside.fbsbx.com/x", { token: "T", fetchImpl });
    expect(out.mimeType).toBe("image/jpeg");
    expect(out.buffer.equals(JPEG)).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith("https://lookaside.fbsbx.com/x", expect.objectContaining({ headers: { Authorization: "Bearer T" } }));
  });
  it("refuses non-Meta hosts without fetching", async () => {
    const fetchImpl = jest.fn();
    await expect(downloadMetaMedia("https://example.com/a.jpg", { fetchImpl })).rejects.toThrow("url_blocked");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("fails on non-200 and on oversize", async () => {
    await expect(downloadMetaMedia("https://x.fbcdn.net/a", { fetchImpl: async () => res(JPEG, { status: 404 }) })).rejects.toThrow("fetch_failed");
    await expect(downloadMetaMedia("https://x.fbcdn.net/a", { fetchImpl: async () => res(JPEG), maxBytes: 4 })).rejects.toThrow("too_large");
  });
});

describe("whatsappMediaInfo", () => {
  it("reads the Graph media endpoint", async () => {
    const fetchImpl = jest.fn(async () => res({ url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1", mime_type: "image/jpeg" }));
    const out = await whatsappMediaInfo("1234567890", "TOKEN", fetchImpl);
    expect(out).toEqual({ url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1", mimeType: "image/jpeg" });
    expect((fetchImpl.mock.calls[0] as unknown[])[0]).toMatch(/\/v\d+\.\d+\/1234567890$/);
  });
  it("rejects odd ids", async () => {
    await expect(whatsappMediaInfo("../me", "T", jest.fn())).rejects.toThrow("url_blocked");
  });
});

describe("rehostAttachments", () => {
  it("stores each media attachment, fills mediaId/mime, returns the first id; skips cards; never throws", async () => {
    const media = {
      ingestInboundAttachment: jest.fn(async () => ({ id: "med_1", mimeType: "image/jpeg" })),
    };
    const list = [
      att({ type: "share", url: "https://www.instagram.com/p/x" }),
      att({ type: "image", url: "https://x.fbcdn.net/a.jpg" }),
      att({ type: "video", url: "https://x.fbcdn.net/broken.mp4" }),
    ];
    const fetchImpl = jest.fn(async (u: string) => (u.includes("broken") ? res(JPEG, { status: 500 }) : res(JPEG)));
    const first = await rehostAttachments(media as never, "ws1", list, { fileStem: "facebook-m1", fetchImpl });
    expect(first).toBe("med_1");
    expect(list[1]).toMatchObject({ mediaId: "med_1", mime: "image/jpeg" });
    expect(list[0].mediaId).toBeNull();
    expect(list[2].mediaId).toBeNull();
    expect(media.ingestInboundAttachment).toHaveBeenCalledTimes(1);
    expect(media.ingestInboundAttachment).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "ws1", attachmentType: "image", fileName: "facebook-m1-2" }));
  });
  it("is a no-op without a media service", async () => {
    expect(await rehostAttachments(undefined, "ws", [att({ url: "https://x.fbcdn.net/a" })], { fileStem: "x" })).toBeNull();
  });
});

describe("rehostWhatsAppMedia", () => {
  it("resolves the id, downloads with the token and stores", async () => {
    const fetchImpl = jest.fn(async (u: string) =>
      u.includes("lookaside")
        ? res(Buffer.from("OggS\0\0\0\0\0\0\0\0\0\0\0\0"), { type: "audio/ogg" })
        : res({ url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=9", mime_type: "audio/ogg" }),
    );
    const media = { ingestInboundAttachment: jest.fn(async () => ({ id: "med_a", mimeType: "audio/ogg" })) };
    const a = att({ type: "audio", mime: "audio/ogg; codecs=opus" });
    const id = await rehostWhatsAppMedia(media as never, "ws1", a, "9", "TOK", { fileStem: "whatsapp-wamid.X", fetchImpl });
    expect(id).toBe("med_a");
    expect(a.mediaId).toBe("med_a");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const c of fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>) {
      expect(c[1].headers).toEqual({ Authorization: "Bearer TOK" });
    }
    expect(media.ingestInboundAttachment).toHaveBeenCalledWith(expect.objectContaining({ attachmentType: "audio" }));
  });
  it("returns null without a token or on failure", async () => {
    const media = { ingestInboundAttachment: jest.fn() };
    expect(await rehostWhatsAppMedia(media as never, "ws", att({}), "9", undefined, { fileStem: "x" })).toBeNull();
    expect(
      await rehostWhatsAppMedia(media as never, "ws", att({}), "9", "T", { fileStem: "x", fetchImpl: async () => res({}, { status: 400 }) }),
    ).toBeNull();
    expect(media.ingestInboundAttachment).not.toHaveBeenCalled();
  });
});
