import { useState } from "react";
import { api, ApiError } from "@/api/client";
import { useTweaks } from "@/tweaks/context";
import { makeTx } from "@/lib/tx";
import { usePermissions } from "@/auth/usePermissions";

export interface BlockContactButtonProps {
  contactId: string;
  /** Whether the contact is blocked now (Contact.blockedAt != null). */
  blocked: boolean;
  /** Called after the server accepted the change. */
  onChange?: (blocked: boolean, blockedAt: string | null) => void;
  /** Button size; "sm" for toolbars. */
  size?: "sm" | "md";
  /** Skip the confirmation prompt (tests / callers with their own confirm). */
  confirm?: boolean;
}

/**
 * respond.io parity: block / unblock a contact. Blocking hides their new
 * messages from the inbox, stops automations (running workflows are
 * cancelled) and keeps the history; unblocking restores normal handling.
 */
export function BlockContactButton({ contactId, blocked, onChange, size = "md", confirm = true }: BlockContactButtonProps) {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const { can } = usePermissions();
  const [state, setState] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isBlocked = state ?? blocked;

  const [lastBlocked, setLastBlocked] = useState(blocked);
  if (lastBlocked !== blocked) {
    setLastBlocked(blocked);
    setState(null);
  }

  const run = async () => {
    if (
      confirm &&
      !isBlocked &&
      !window.confirm(
        tx(
          "Block this contact? Their new messages won't open conversations or start automations, and running workflows for them stop.",
          "حظر جهة الاتصال؟ لن تفتح رسائلها الجديدة محادثات ولن تبدأ أي أتمتة، وستتوقف مسارات الأتمتة الجارية لها.",
        ),
      )
    )
      return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ blocked: boolean; blockedAt: string | null }>(
        `/contacts/${contactId}/${isBlocked ? "unblock" : "block"}`,
        {},
      );
      setState(res.blocked);
      onChange?.(res.blocked, res.blockedAt ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : tx("Request failed", "فشل الطلب"));
    } finally {
      setBusy(false);
    }
  };

  const allowed = can("contacts.update");
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 2 }}>
      <button
        type="button"
        className={`btn ${size === "sm" ? "sm" : ""} ${isBlocked ? "" : "ghost"}`}
        style={isBlocked ? undefined : { color: "var(--bad)" }}
        disabled={busy || !allowed}
        aria-pressed={isBlocked}
        title={allowed ? undefined : tx("You don't have permission to do this", "ليست لديك صلاحية للقيام بذلك")}
        onClick={() => void run()}
      >
        {busy ? tx("Saving…", "جارٍ الحفظ…") : isBlocked ? tx("Unblock contact", "إلغاء الحظر") : tx("Block contact", "حظر جهة الاتصال")}
      </button>
      {error && (
        <span role="alert" dir="auto" style={{ fontSize: 11, color: "var(--bad)" }}>
          {error}
        </span>
      )}
    </span>
  );
}
