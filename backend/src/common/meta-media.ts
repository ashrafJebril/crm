import { Logger } from "@nestjs/common";
import { graphVersion, metaGraphBase } from "../channels/whatsapp/meta-graph.client";
import type { MediaService } from "../media/media.service";
import { redactUrl } from "./redact-url";
import { isRehostable, mediaHint, type MessageAttachment } from "./meta-attachments";

/**
 * respond.io parity (parity:meta): download Meta media and keep our own copy.
 * Meta CDN URLs (Messenger / Instagram attachments, story and reel previews)
 * expire within days, and WhatsApp media is only reachable through the Graph
 * media endpoint with the business token. Nothing here throws into a webhook:
 * a failed download leaves the attachment with its URL and no `mediaId`.
 */

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Hard cap on a downloaded file (the media service applies its per-kind limits after). */
export const META_MEDIA_MAX_BYTES = 64 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const log = new Logger("MetaMedia");

const META_HOSTS = [
  /(^|\.)fbcdn\.net$/i,
  /(^|\.)fbsbx\.com$/i,
  /(^|\.)cdninstagram\.com$/i,
  /(^|\.)facebook\.com$/i,
  /(^|\.)instagram\.com$/i,
  /(^|\.)whatsapp\.net$/i,
  /(^|\.)fbcdn\.com$/i,
];

/**
 * Only Meta's own https hosts are fetched (the URL comes from a signed webhook,
 * but a download must never be steerable to an internal address). The Graph
 * stub base (`META_GRAPH_BASE_URL`, loopback only) is honoured for the media
 * endpoint's own URLs.
 */
export function isMetaMediaUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol === "https:" && !u.username && !u.password) return META_HOSTS.some((re) => re.test(u.hostname));
  const stub = metaGraphBase();
  return stub.startsWith("http://127.0.0.1:") && raw.startsWith(`${stub}/`);
}

export class MetaMediaError extends Error {
  constructor(readonly code: "url_blocked" | "fetch_failed" | "too_large" | "timeout") {
    super(code);
    this.name = "MetaMediaError";
  }
}

/** GET a Meta media URL (optionally with the business token) → bytes + content type. */
export async function downloadMetaMedia(
  url: string,
  opts: { token?: string; fetchImpl?: FetchLike; maxBytes?: number } = {},
): Promise<{ buffer: Buffer; mimeType: string }> {
  if (!isMetaMediaUrl(url)) throw new MetaMediaError("url_blocked");
  const doFetch: FetchLike = opts.fetchImpl ?? ((u, i) => fetch(u, i));
  let res: Response;
  try {
    res = await doFetch(url, {
      method: "GET",
      headers: opts.token ? { Authorization: `Bearer ${opts.token}` } : {},
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new MetaMediaError((e as Error)?.name === "TimeoutError" ? "timeout" : "fetch_failed");
  }
  if (!res.ok) {
    log.warn(`Meta media GET ${redactUrl(url)} -> ${res.status}`);
    throw new MetaMediaError("fetch_failed");
  }
  const max = opts.maxBytes ?? META_MEDIA_MAX_BYTES;
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) throw new MetaMediaError("too_large");
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > max) throw new MetaMediaError("too_large");
  const mimeType = res.headers.get("content-type")?.split(";")[0]?.trim() || "";
  return { buffer, mimeType };
}

/** WhatsApp Cloud: `GET /{media-id}` → the short-lived download URL and its type. */
export async function whatsappMediaInfo(
  mediaId: string,
  token: string,
  fetchImpl?: FetchLike,
): Promise<{ url: string; mimeType: string | null }> {
  if (!/^[A-Za-z0-9_.-]{1,128}$/.test(mediaId)) throw new MetaMediaError("url_blocked");
  const doFetch: FetchLike = fetchImpl ?? ((u, i) => fetch(u, i));
  const href = `${metaGraphBase()}/${graphVersion()}/${encodeURIComponent(mediaId)}`;
  let res: Response;
  try {
    res = await doFetch(href, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    throw new MetaMediaError((e as Error)?.name === "TimeoutError" ? "timeout" : "fetch_failed");
  }
  const body = (await res.json().catch(() => null)) as { url?: unknown; mime_type?: unknown } | null;
  if (!res.ok || !body || typeof body.url !== "string") {
    log.warn(`WhatsApp media info ${mediaId} -> ${res.status}`);
    throw new MetaMediaError("fetch_failed");
  }
  return { url: body.url, mimeType: typeof body.mime_type === "string" ? body.mime_type : null };
}

type Ingest = Pick<MediaService, "ingestInboundAttachment">;

/**
 * Download every re-hostable attachment, store it through the media service
 * (typed from its bytes) and fill `mediaId` / `mime`. Sequential, never
 * throws. Returns the first stored media id (`Message.attach`).
 */
export async function rehostAttachments(
  media: Ingest | undefined,
  workspaceId: string,
  attachments: MessageAttachment[],
  opts: { fileStem: string; token?: string; fetchImpl?: FetchLike },
): Promise<string | null> {
  if (!media) return null;
  let first: string | null = null;
  for (const [i, a] of attachments.entries()) {
    if (!isRehostable(a)) continue;
    try {
      const { buffer, mimeType } = await downloadMetaMedia(a.url!, { token: opts.token, fetchImpl: opts.fetchImpl });
      const row = await media.ingestInboundAttachment({
        workspaceId,
        buffer,
        attachmentType: mediaHint(a.type),
        declaredMimes: [a.mime ?? undefined, mimeType],
        fileName: `${opts.fileStem}-${i + 1}`,
      });
      a.mediaId = row.id;
      a.mime = row.mimeType ?? a.mime;
      first ??= row.id;
    } catch (e) {
      log.warn(`attachment re-host failed (${a.type}): ${(e as Error)?.message ?? "error"}`);
    }
  }
  return first;
}

/**
 * WhatsApp: resolve the media id, download with the token, store. Fills only
 * `mediaId` and `mime` (the Graph download URL needs the token and expires,
 * so it is never kept). Never throws; null on failure.
 */
export async function rehostWhatsAppMedia(
  media: Ingest | undefined,
  workspaceId: string,
  attachment: MessageAttachment,
  waMediaId: string | undefined,
  token: string | undefined,
  opts: { fileStem: string; fetchImpl?: FetchLike },
): Promise<string | null> {
  if (!media || !waMediaId || !token) return null;
  try {
    const info = await whatsappMediaInfo(waMediaId, token, opts.fetchImpl);
    const { buffer, mimeType } = await downloadMetaMedia(info.url, { token, fetchImpl: opts.fetchImpl });
    const row = await media.ingestInboundAttachment({
      workspaceId,
      buffer,
      attachmentType: mediaHint(attachment.type),
      declaredMimes: [attachment.mime ?? undefined, info.mimeType ?? undefined, mimeType],
      fileName: `${opts.fileStem}`,
    });
    attachment.mediaId = row.id;
    attachment.mime = row.mimeType ?? attachment.mime;
    return row.id;
  } catch (e) {
    log.warn(`WhatsApp media re-host failed (${attachment.type}): ${(e as Error)?.message ?? "error"}`);
    return null;
  }
}
