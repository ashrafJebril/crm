import { useState } from "react";
import { api, ApiError } from "@/api/client";
import { makeTx } from "@/lib/tx";
import { useTweaks } from "@/tweaks/context";
import { Popover } from "../Popover";
import type { ConversationState } from "./CloseConversationDialog";
import { customSnoozeError, isSnoozed, snoozeUntil, toLocalInput, SNOOZE_PRESETS, type SnoozePreset } from "./SnoozeMenu.model";

export interface SnoozeMenuProps {
  conversationId: string;
  /** The conversation's current snoozedUntil (ISO) — shows "Unsnooze" while set. */
  snoozedUntil?: string | null;
  /** After the server accepted a snooze/unsnooze (the response's state fields). */
  onChange?: (state: ConversationState | null) => void;
  disabled?: boolean;
}

/**
 * respond.io parity: snooze an open conversation until a time (1 hour,
 * 3 hours, tomorrow 9:00, next week, or a custom time). The conversation
 * comes back on its own when the time is up or the customer writes.
 */
export function SnoozeMenu({ conversationId, snoozedUntil, onChange, disabled }: SnoozeMenuProps) {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [custom, setCustom] = useState(() => toLocalInput(snoozeUntil("tomorrow")));
  const snoozed = isSnoozed(snoozedUntil);
  const locale = t.lang === "ar" ? "ar" : "en";
  const fmt = (d: Date) => d.toLocaleString(locale, { weekday: "short", hour: "numeric", minute: "2-digit", day: "numeric", month: "short" });

  const label = (p: SnoozePreset) =>
    ({
      "1h": tx("In 1 hour", "بعد ساعة"),
      "3h": tx("In 3 hours", "بعد 3 ساعات"),
      tomorrow: tx("Tomorrow at 9:00", "غدًا الساعة 9:00"),
      next_week: tx("Next week", "الأسبوع القادم"),
    })[p];

  const call = async (fn: () => Promise<{ conversation?: ConversationState | null }>, close: () => void) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      onChange?.(res?.conversation ?? null);
      close();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : tx("Could not snooze", "تعذّر التأجيل"));
    } finally {
      setBusy(false);
    }
  };
  const snoozeAt = (until: Date, close: () => void) =>
    call(() => api.post(`/conversations/${conversationId}/snooze`, { until: until.toISOString() }), close);

  const customErr = customSnoozeError(custom);
  const customMsg =
    customErr === "past"
      ? tx("Pick a time in the future", "اختر وقتًا في المستقبل")
      : customErr === "too_far"
        ? tx("Up to one year ahead", "حتى سنة واحدة كحد أقصى")
        : customErr === "invalid"
          ? tx("Pick a date and time", "اختر التاريخ والوقت")
          : null;

  return (
    <Popover
      role="menu"
      ariaLabel={tx("Snooze", "تأجيل")}
      title={snoozed && snoozedUntil ? `${tx("Snoozed until", "مؤجّلة حتى")} ${fmt(new Date(snoozedUntil))}` : tx("Snooze", "تأجيل")}
      disabled={disabled || busy}
      triggerClassName={`btn sm ${snoozed ? "primary" : "ghost"}`}
      panelStyle={{ minWidth: 240 }}
      trigger={
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <span aria-hidden>⏰</span>
          {snoozed ? tx("Snoozed", "مؤجّلة") : tx("Snooze", "تأجيل")}
        </span>
      }
    >
      {(close) => (
        <div role="none" style={{ display: "grid", gap: 2 }}>
          {snoozed && (
            <button
              type="button"
              role="menuitem"
              className="btn sm ghost"
              style={{ justifyContent: "flex-start" }}
              onClick={() => void call(() => api.post(`/conversations/${conversationId}/unsnooze`), close)}
            >
              {tx("Unsnooze now", "إلغاء التأجيل الآن")}
            </button>
          )}
          {SNOOZE_PRESETS.map((p) => {
            const until = snoozeUntil(p);
            return (
              <button
                key={p}
                type="button"
                role="menuitem"
                className="btn sm ghost"
                style={{ display: "flex", justifyContent: "space-between", gap: 12 }}
                onClick={() => void snoozeAt(until, close)}
              >
                <span>{label(p)}</span>
                <span className="muted" style={{ fontSize: 11 }}>
                  {fmt(until)}
                </span>
              </button>
            );
          })}
          <div style={{ borderTop: "1px solid var(--line-soft)", marginTop: 4, paddingTop: 6, display: "grid", gap: 4 }}>
            <span style={{ fontSize: 11, color: "var(--ink-3)" }}>{tx("Custom time", "وقت مخصّص")}</span>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                type="datetime-local"
                aria-label={tx("Snooze until", "تأجيل حتى")}
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                style={{ flex: 1, height: 30 }}
              />
              <button type="button" className="btn sm primary" disabled={!!customErr || busy} onClick={() => void snoozeAt(new Date(custom), close)}>
                {tx("Snooze", "تأجيل")}
              </button>
            </div>
            {customMsg && <span style={{ fontSize: 11, color: "var(--ink-3)" }}>{customMsg}</span>}
          </div>
          {error && (
            <span role="alert" dir="auto" style={{ fontSize: 11.5, color: "var(--bad)" }}>
              {error}
            </span>
          )}
        </div>
      )}
    </Popover>
  );
}
