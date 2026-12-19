import { useEffect, useState } from "react";
import { api, ApiError } from "@/api/client";
import { useFetch } from "@/api/useFetch";
import { Modal } from "@/components/Modal";
import { makeTx } from "@/lib/tx";
import { useTweaks } from "@/tweaks/context";
import {
  closeBody,
  closeRequirements,
  normalizeMode,
  type ClosingCategory,
  type ClosingNoteMode,
} from "./CloseConversationDialog.model";

/** The state fields every routing action returns (`conversation` in the response). */
export interface ConversationState {
  id: string;
  status: string;
  version: number;
  assigneeId: string | null;
  teamId: string | null;
  aiEnabled: boolean;
  aiPausedAt: string | null;
  snoozedUntil: string | null;
  openedAt: string | null;
  openedSource: string | null;
  closedAt: string | null;
  closedBySource: string | null;
  closedById: string | null;
  closingSummary: string | null;
  closingCategory: { id: string; name: string } | null;
}

export const CLOSING_CATEGORIES_PATH = "/closing-categories";
export const CONVERSATION_SETTINGS_PATH = "/settings/conversations";

export interface CloseConversationDialogProps {
  open: boolean;
  conversationId: string;
  onClose: () => void;
  /** After the server closed it (the response's state fields). */
  onClosed?: (state: ConversationState | null) => void;
  /** Prefills the summary (e.g. the AI resolution summary). */
  defaultSummary?: string | null;
}

/**
 * respond.io parity: "Close conversation" with closing notes. Shows the
 * category select and summary when the workspace's closing-note mode asks for
 * them (required fields are marked and enforced; the server enforces too) and
 * calls POST /conversations/:id/close.
 */
export function CloseConversationDialog({ open, conversationId, onClose, onClosed, defaultSummary }: CloseConversationDialogProps) {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const settings = useFetch<{ closingNoteMode: ClosingNoteMode }>(open ? CONVERSATION_SETTINGS_PATH : null, { staleMs: 60_000 });
  const cats = useFetch<ClosingCategory[]>(open ? CLOSING_CATEGORIES_PATH : null, { staleMs: 60_000 });
  const [categoryId, setCategoryId] = useState("");
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setCategoryId("");
      setSummary(defaultSummary ?? "");
      setError(null);
    }
  }, [open, defaultSummary]);

  if (!open) return null;
  const mode = normalizeMode(settings.data?.closingNoteMode);
  const req = closeRequirements(mode, { categoryId, summary });
  const categories = (cats.data ?? []).filter((c) => !c.archivedAt);
  const picked = categories.find((c) => c.id === categoryId);

  const submit = async () => {
    if (!req.canSubmit || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ conversation: ConversationState | null }>(
        `/conversations/${conversationId}/close`,
        req.showNotes ? closeBody(categoryId, summary) : {},
      );
      onClosed?.(res?.conversation ?? null);
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : tx("Could not close the conversation", "تعذّر إغلاق المحادثة"));
    } finally {
      setBusy(false);
    }
  };

  const req2 = (label: string, required: boolean) => (required ? `${label} *` : `${label} ${tx("(optional)", "(اختياري)")}`);

  return (
    <Modal onClose={onClose} width={480} label={tx("Close conversation", "إغلاق المحادثة")}>
      <h3 style={{ margin: "0 0 6px" }}>{tx("Close conversation", "إغلاق المحادثة")}</h3>
      <p style={{ margin: "0 0 12px", color: "var(--ink-3)", fontSize: 13 }}>
        {req.showNotes
          ? tx("Add closing notes so your team knows how it ended.", "أضف ملاحظات الإغلاق ليعرف فريقك كيف انتهت المحادثة.")
          : tx("The conversation reopens when the customer writes again.", "ستُفتح المحادثة من جديد عندما يكتب العميل مرة أخرى.")}
      </p>
      {req.showNotes && (
        <div style={{ display: "grid", gap: 10 }}>
          <label style={{ display: "grid", gap: 4 }}>
            <span style={{ fontSize: 12, color: "var(--ink-3)" }}>{req2(tx("Closing category", "فئة الإغلاق"), req.needsCategory)}</span>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              aria-required={req.needsCategory}
              disabled={busy}
              style={{ height: 36 }}
            >
              <option value="">{tx("Select a category", "اختر فئة")}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {picked?.description && (
              <span dir="auto" className="muted" style={{ fontSize: 11.5 }}>
                {picked.description}
              </span>
            )}
          </label>
          <label style={{ display: "grid", gap: 4 }}>
            <span style={{ fontSize: 12, color: "var(--ink-3)" }}>{req2(tx("Summary", "الملخّص"), req.needsSummary)}</span>
            <textarea
              dir="auto"
              rows={4}
              maxLength={4000}
              value={summary}
              disabled={busy}
              aria-required={req.needsSummary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder={tx("What happened in this conversation?", "ماذا حدث في هذه المحادثة؟")}
              style={{ width: "100%", resize: "vertical", boxSizing: "border-box" }}
            />
          </label>
        </div>
      )}
      {error && (
        <div role="alert" dir="auto" style={{ fontSize: 12.5, color: "var(--bad)", marginTop: 8 }}>
          {error}
        </div>
      )}
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
        <button type="button" className="btn" onClick={onClose} disabled={busy}>
          {tx("Cancel", "إلغاء")}
        </button>
        <button type="button" className="btn primary" disabled={!req.canSubmit || busy} onClick={() => void submit()}>
          {busy ? tx("Closing…", "جارٍ الإغلاق…") : tx("Close conversation", "إغلاق المحادثة")}
        </button>
      </div>
    </Modal>
  );
}
