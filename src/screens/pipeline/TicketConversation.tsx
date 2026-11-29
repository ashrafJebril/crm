import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "@/api/client";
import { fetchQueryKey } from "@/api/useFetch";
import { makeTx } from "@/lib/tx";
import type { Lang, Message } from "@/lib/types";
import { bubbleView, dayLabel, senderLabel, senderOf, startsDay, timeLabel } from "./conversationPane";

/** New messages show up without reopening the card. */
const POLL_MS = 15_000;
/** Within this many px of the bottom counts as "reading the latest". */
const NEAR_BOTTOM_PX = 80;

/**
 * A ticket's linked conversation, read-only: every message, oldest first,
 * opened at the newest. Replying happens in the inbox, where each channel's
 * sending rules live; the footer button goes there.
 *
 * Shares its cache entry with the record sheet's conversation summary (the
 * same `GET /conversations/:id`).
 */
export function TicketConversation({
  conversationId,
  lang,
  header,
  onOpenInbox,
}: {
  conversationId: string;
  lang: Lang;
  /** Shown above the thread (the side pane's title row); omitted under a tab. */
  header?: ReactNode;
  onOpenInbox: () => void;
}) {
  const tx = makeTx(lang);
  const path = `/conversations/${encodeURIComponent(conversationId)}`;
  const q = useQuery<{ messages: Message[] }, Error>({
    queryKey: fetchQueryKey(path),
    queryFn: ({ signal }) => api.get<{ messages: Message[] }>(path, signal),
    refetchInterval: POLL_MS,
    // A conversation the viewer may not see answers 404; asking again won't change that.
    retry: (n, e) => !(e instanceof ApiError && (e.status === 404 || e.status === 403)) && n < 2,
  });
  const messages = q.data?.messages ?? [];
  const now = new Date();
  const label = (iso: string | undefined) => dayLabel(iso, lang, tx, now);

  // Open at the newest message, and follow new ones while the reader is at
  // the bottom. Someone reading older messages is left where they are.
  const scroller = useRef<HTMLDivElement | null>(null);
  const atBottom = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, conversationId]);

  const hidden = q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 403);

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", background: "var(--bg)" }}>
      {header}
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
        }}
        style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "14px 16px" }}
      >
        {q.error && !q.data ? (
          <div role="alert" style={{ fontSize: 12.5, color: hidden ? "var(--ink-3)" : "var(--bad)" }}>
            {hidden
              ? tx("This conversation isn't available to you.", "هذه المحادثة غير متاحة لك.")
              : tx("Couldn't load the messages.", "تعذّر تحميل الرسائل.")}
          </div>
        ) : !q.data ? (
          <div className="muted" style={{ fontSize: 12.5 }}>{tx("Loading…", "جارٍ التحميل…")}</div>
        ) : messages.length === 0 ? (
          <div className="muted" style={{ fontSize: 12.5 }}>{tx("No messages yet.", "لا توجد رسائل بعد.")}</div>
        ) : (
          <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
            {messages.map((m, i) => {
              const sender = senderOf(m);
              const out = sender !== "customer";
              const draft = sender === "aiDraft";
              const view = bubbleView(m, tx);
              return (
                <li key={m.id ?? `${m.createdAt ?? m.t}-${i}`} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {startsDay(messages, i, label) && (
                    <span
                      className="mono"
                      style={{
                        alignSelf: "center",
                        fontSize: 10,
                        color: "var(--ink-3)",
                        padding: "2px 9px",
                        borderRadius: 999,
                        border: "1px solid var(--line)",
                        background: "var(--bg-1)",
                      }}
                    >
                      {label(m.createdAt)}
                    </span>
                  )}
                  <div
                    data-sender={sender}
                    style={{
                      alignSelf: out ? "flex-end" : "flex-start",
                      maxWidth: "86%",
                      padding: "8px 11px",
                      borderRadius: 12,
                      fontSize: 13,
                      lineHeight: 1.45,
                      background: out ? "var(--bubble-out)" : "var(--bubble-in)",
                      // A draft that never went out is dashed and dimmed, as in the inbox.
                      border: `1px ${draft ? "dashed" : "solid"} ${out ? "var(--bubble-out-line)" : "var(--bubble-in-line)"}`,
                      opacity: draft ? 0.75 : 1,
                    }}
                  >
                    {view.chip && (
                      <span
                        style={{
                          display: "inline-block",
                          fontSize: 11.5,
                          color: "var(--ink-1)",
                          padding: "2px 8px",
                          borderRadius: 6,
                          background: "var(--bg-2)",
                          border: "1px solid var(--line)",
                          marginBlockEnd: view.text ? 5 : 0,
                        }}
                      >
                        📎 {view.chip}
                      </span>
                    )}
                    {view.note ? (
                      <div style={{ fontStyle: "italic", color: "var(--ink-3)" }}>{view.note}</div>
                    ) : view.text ? (
                      <div dir="auto" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: "var(--ink)" }}>
                        {view.text}
                      </div>
                    ) : null}
                    {m.transcript && (
                      <div
                        dir="auto"
                        title={tx("What the AI heard in this voice message", "ما سمعه الذكاء الاصطناعي في هذه الرسالة الصوتية")}
                        style={{ marginTop: 5, fontSize: 12, fontStyle: "italic", color: "var(--ink-2)", overflowWrap: "anywhere" }}
                      >
                        “{m.transcript}”
                      </div>
                    )}
                    <div className="mono" style={{ marginTop: 4, fontSize: 10, color: "var(--ink-3)" }}>
                      {senderLabel(sender, tx)}
                      {" · "}
                      <bdi>{timeLabel(m)}</bdi>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      <div
        style={{
          padding: "10px 16px",
          borderTop: "1px solid var(--line)",
          background: "var(--bg-1)",
          display: "flex",
          alignItems: "center",
          gap: 10,
        }}
      >
        <span style={{ fontSize: 11.5, color: "var(--ink-3)" }}>{tx("Read-only here", "للقراءة فقط هنا")}</span>
        <button type="button" className="btn primary sm" style={{ marginInlineStart: "auto" }} onClick={onOpenInbox}>
          {tx("Reply in inbox", "الرد في صندوق الوارد")}
        </button>
      </div>
    </div>
  );
}
