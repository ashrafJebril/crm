import { useState } from "react";
import { api, ApiError } from "@/api/client";
import { useFetch } from "@/api/useFetch";
import { Modal } from "@/components/Modal";
import type { Tx } from "@/lib/tx";
import { inputStyle } from "../../settings/form";
import { CURRENCIES, orderBody, parseOrderValue } from "../../ads/salesTrackingModel";

/** What `POST /orders` returns (the fields the inbox uses). */
export interface CreatedOrder {
  id: string;
  publicId: string;
  value: number;
  currency: string;
  status: string;
  adReferralId: string | null;
  ad: { adName: string | null; headline: string | null; campaignName: string | null } | null;
  /** queued | skipped | null (no Purchase queued). */
  capiStatus: string | null;
}

export interface RecordOrderDialogProps {
  contactId: string;
  /** The open conversation: the order is attributed to its ad click first. */
  conversationId?: string | null;
  onCreated?: (order: CreatedOrder) => void;
  onClose: () => void;
  tx: Tx;
}

/**
 * respond.io parity — "Record order" from the inbox: value, currency, note →
 * `POST /orders`. The server attributes it to the ad that brought the
 * customer and (when Sales tracking says so) sends a Purchase to Meta.
 */
export function RecordOrderDialog({ contactId, conversationId, onCreated, onClose, tx }: RecordOrderDialogProps) {
  const settings = useFetch<{ defaultCurrency?: string }>("/settings/capi", { staleMs: 60_000 });
  const [value, setValue] = useState("");
  const [currency, setCurrency] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<CreatedOrder | null>(null);
  // A member without connectors.view gets 403 here: JOD is the default then.
  const cur = currency ?? settings.data?.defaultCurrency ?? "JOD";
  const parsed = parseOrderValue(value);

  const submit = async () => {
    if (parsed === null) return setError(tx("Enter the order value, e.g. 41.5", "أدخل قيمة الطلب، مثل 41.5"));
    setBusy(true);
    setError(null);
    try {
      const order = await api.post<CreatedOrder>("/orders", orderBody({ contactId, conversationId, value: parsed, currency: cur, note }));
      setDone(order);
      onCreated?.(order);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : tx("Could not record the order", "تعذّر تسجيل الطلب"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} label={tx("Record order", "تسجيل طلب")} width={420}>
      <div style={{ display: "grid", gap: 12 }}>
        <div style={{ fontWeight: 650, fontSize: 15 }}>{tx("Record order", "تسجيل طلب")}</div>
        {done ? (
          <>
            <div style={{ fontSize: 13 }}>
              {tx("Order recorded", "تم تسجيل الطلب")}: <bdi dir="ltr">{`${done.currency} ${done.value}`}</bdi>
            </div>
            <div className="muted" style={{ fontSize: 12.5 }}>
              {done.ad
                ? tx(`Credited to the ad: ${done.ad.adName ?? done.ad.headline ?? ""}`, `نُسب إلى الإعلان: ${done.ad.adName ?? done.ad.headline ?? ""}`)
                : tx("No ad click in the attribution window: counted as direct.", "لا نقرة إعلان ضمن نافذة الإسناد: يُحتسب مباشرًا.")}
            </div>
            {done.capiStatus === "queued" && (
              <div className="muted" style={{ fontSize: 12.5 }}>{tx("A Purchase event is being sent to Meta.", "يجري إرسال حدث Purchase إلى Meta.")}</div>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="button" className="btn primary" onClick={onClose}>
                {tx("Done", "تم")}
              </button>
            </div>
          </>
        ) : (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 8 }}>
              <label style={{ display: "grid", gap: 4 }}>
                <span className="muted" style={{ fontSize: 11.5 }}>{tx("Value", "القيمة")}</span>
                <input
                  style={inputStyle}
                  dir="ltr"
                  inputMode="decimal"
                  autoFocus
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void submit();
                  }}
                />
              </label>
              <label style={{ display: "grid", gap: 4 }}>
                <span className="muted" style={{ fontSize: 11.5 }}>{tx("Currency", "العملة")}</span>
                <select style={inputStyle} value={cur} onChange={(e) => setCurrency(e.target.value)}>
                  {[...new Set([cur, ...CURRENCIES])].map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label style={{ display: "grid", gap: 4 }}>
              <span className="muted" style={{ fontSize: 11.5 }}>{tx("Note (optional)", "ملاحظة (اختياري)")}</span>
              <textarea style={{ ...inputStyle, height: 70, padding: 10, resize: "vertical" }} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
            </label>
            {error && <div style={{ color: "var(--bad, #c53030)", fontSize: 12.5 }}>{error}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
                {tx("Cancel", "إلغاء")}
              </button>
              <button type="button" className="btn primary" onClick={submit} disabled={busy || parsed === null}>
                {busy ? tx("Saving…", "جارٍ الحفظ…") : tx("Record order", "تسجيل الطلب")}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
