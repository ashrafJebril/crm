import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { API_BASE, tokenStore } from "@/api/client";
import type { Tx } from "@/lib/tx";
import {
  cardHeading,
  cardKind,
  mediaFamily,
  normalizeAttachments,
  openTarget,
  rawDetails,
  unsupportedHint,
  type MessageAttachment,
} from "./AttachmentCards.model";

/**
 * respond.io parity (parity:meta): renders a message's structured
 * `attachments` — photos, video and voice players, file chips, stickers, and
 * cards for shared reels / posts / links, story mentions and replies, and
 * unsupported content (with the raw JSON behind "Show details").
 *
 * Media we re-hosted (`mediaId`) loads from `/media/:id/file` with the session
 * token; otherwise the provider URL is used directly (Meta CDN URLs expire, so
 * a broken one falls back to a readable line).
 *
 * When a message has attachments, render this INSTEAD of the legacy `attach`
 * preview (the first attachment's `mediaId` is the same file as `attach`), and
 * pass `hasCards = true` to `messageBodyView` so a tagged body is hidden.
 */
export interface AttachmentCardsProps {
  /** `message.attachments` as the API returns it (unknown JSON is fine). */
  attachments: unknown;
  /** `message.from`: "them" (customer) | "human" | "ai". */
  from: string;
  tx: Tx;
}

export function AttachmentCards({ attachments, from, tx }: AttachmentCardsProps) {
  const list = normalizeAttachments(attachments);
  if (list.length === 0) return null;
  const mine = from !== "them";
  return (
    <div
      style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6, alignItems: mine ? "flex-end" : "flex-start" }}
      data-testid="attachment-cards"
    >
      {list.map((a, i) => (
        <AttachmentCard key={`${a.type}-${a.mediaId ?? a.url ?? i}-${i}`} a={a} tx={tx} />
      ))}
    </div>
  );
}

const CARD: CSSProperties = {
  width: 260,
  maxWidth: "100%",
  border: "1px solid var(--line-soft)",
  borderRadius: 10,
  background: "var(--bg-2)",
  overflow: "hidden",
};

function AttachmentCard({ a, tx }: { a: MessageAttachment; tx: Tx }) {
  const kind = cardKind(a);
  if (kind === "media") return <MediaView a={a} tx={tx} />;
  if (kind === "file") return <FileChip a={a} tx={tx} />;
  if (kind === "sticker") return <MediaView a={a} tx={tx} size={120} />;
  if (kind === "unsupported") return <UnsupportedCard a={a} tx={tx} />;

  const open = openTarget(a, tx);
  const words = a.caption ?? a.title;
  return (
    <div style={CARD}>
      <div className="muted" style={{ fontSize: 11, padding: "6px 10px", borderBottom: "1px solid var(--line-soft)" }}>
        {cardHeading(a, tx)}
      </div>
      {(kind === "post" || kind === "story") && (a.mediaId || a.url || a.thumbnail) && (
        <MediaView a={a} tx={tx} bare thumbnail={a.thumbnail} />
      )}
      {words && kind !== "story" && (
        <div style={{ padding: "6px 10px", fontSize: 13, whiteSpace: "pre-wrap", wordBreak: "break-word" }} dir="auto">
          {words}
        </div>
      )}
      {open && (
        <div style={{ padding: "6px 10px 8px" }}>
          <a className="btn" href={open.href} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12 }}>
            {open.label}
          </a>
        </div>
      )}
    </div>
  );
}

function UnsupportedCard({ a, tx }: { a: MessageAttachment; tx: Tx }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={CARD}>
      <div style={{ padding: "8px 10px", fontSize: 13 }}>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>{cardHeading(a, tx)}</div>
        <div className="muted" style={{ fontSize: 12 }}>
          {unsupportedHint(tx)}
        </div>
      </div>
      <div style={{ padding: "0 10px 8px" }}>
        <button type="button" className="btn" style={{ fontSize: 12 }} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? tx("Hide details", "إخفاء التفاصيل") : tx("Show details", "عرض التفاصيل")}
        </button>
        {open && (
          <pre
            className="mono"
            dir="ltr"
            style={{ marginTop: 6, maxHeight: 220, overflow: "auto", fontSize: 10, background: "var(--bg-1, #111)", padding: 8, borderRadius: 6 }}
          >
            {rawDetails(a.raw)}
          </pre>
        )}
      </div>
    </div>
  );
}

function FileChip({ a, tx }: { a: MessageAttachment; tx: Tx }) {
  const src = useMediaSrc(a.mediaId, a.url);
  const name = a.title ?? tx("File", "ملف");
  if (!src.url) {
    return (
      <span className="badge" title={name}>
        📎 {name}
      </span>
    );
  }
  return (
    <a className="btn" href={src.url} target="_blank" rel="noopener noreferrer" download={a.title ?? undefined} style={{ maxWidth: 260 }}>
      📎 {name} · {tx("Open", "فتح")}
    </a>
  );
}

function MediaView({
  a,
  tx,
  size = 260,
  bare = false,
  thumbnail = null,
}: {
  a: MessageAttachment;
  tx: Tx;
  size?: number;
  bare?: boolean;
  thumbnail?: string | null;
}) {
  const src = useMediaSrc(a.mediaId, a.url ?? thumbnail);
  const [broken, setBroken] = useState(false);
  const family = mediaFamily({ type: a.type, mime: src.mime ?? a.mime });
  const frame: CSSProperties = bare
    ? { width: "100%", display: "block", maxHeight: 320, objectFit: "cover", background: "#000" }
    : { maxWidth: size, maxHeight: size === 260 ? 320 : size, borderRadius: 8, display: "block" };

  let body: ReactNode;
  if (src.loading) {
    body = (
      <div className="mono muted pulse" style={{ width: bare ? "100%" : 160, height: 120, background: "var(--bg-2)", borderRadius: bare ? 0 : 8, display: "grid", placeItems: "center", fontSize: 10 }}>
        …
      </div>
    );
  } else if (!src.url || broken) {
    body = (
      <div className="muted" style={{ fontSize: 12, padding: bare ? "6px 10px" : 0 }}>
        {tx("Media couldn't be loaded — view it in the app it came from", "تعذّر تحميل الوسائط — اعرضها في التطبيق الذي أُرسلت منه")}
      </div>
    );
  } else if (family === "video") {
    body = <video src={src.url} controls playsInline preload="metadata" style={{ ...frame, background: "#000" }} onError={() => setBroken(true)} />;
  } else if (family === "audio") {
    body = <audio src={src.url} controls preload="metadata" aria-label={tx("Voice message", "رسالة صوتية")} style={{ width: 260, maxWidth: "100%", display: "block" }} onError={() => setBroken(true)} />;
  } else {
    body = <img src={src.url} alt={a.caption ?? a.title ?? ""} loading="lazy" style={frame} onError={() => setBroken(true)} />;
  }
  return <div>{body}</div>;
}

/**
 * A displayable URL for an attachment: our re-hosted file (fetched with the
 * session token, as an object URL) or the provider URL.
 */
function useMediaSrc(mediaId: string | null, fallbackUrl: string | null): { url: string | null; mime: string | null; loading: boolean } {
  const [state, setState] = useState<{ url: string | null; mime: string | null; loading: boolean }>(() => ({
    url: mediaId ? null : fallbackUrl,
    mime: null,
    loading: !!mediaId,
  }));
  useEffect(() => {
    if (!mediaId) {
      setState({ url: fallbackUrl, mime: null, loading: false });
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    const token = tokenStore.get();
    setState({ url: null, mime: null, loading: true });
    fetch(`${API_BASE}/media/${encodeURIComponent(mediaId)}/file`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((b) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(b);
        setState({ url: objectUrl, mime: b.type || null, loading: false });
      })
      .catch(() => {
        if (!cancelled) setState({ url: fallbackUrl, mime: null, loading: false });
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [mediaId, fallbackUrl]);
  return state;
}

export default AttachmentCards;
