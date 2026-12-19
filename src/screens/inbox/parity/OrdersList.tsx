import { useState } from "react";
import { api, ApiError } from "@/api/client";
import { useFetch } from "@/api/useFetch";
import { usePermissions } from "@/auth/usePermissions";
import type { Tx } from "@/lib/tx";
import { ORDER_STATUSES, orderStatusLabel } from "../../ads/salesTrackingModel";

export interface ContactOrder {
  id: string;
  publicId: string;
  value: number;
  currency: string;
  status: string;
  note: string | null;
  createdAt: string;
  conversationId: string | null;
  ad: { adName: string | null; headline: string | null; campaignName: string | null } | null;
}

interface ContactOrders {
  items: ContactOrder[];
  total: number;
  paidTotals: Array<{ currency: string; amount: number }>;
}

export interface OrdersListProps {
  contactId: string;
  tx: Tx;
  /** Bump to reload (e.g. after RecordOrderDialog's onCreated). */
  reloadKey?: number;
}

/**
 * respond.io parity — a contact's orders (newest first) with the ad each was
 * credited to and a status switch (paid / pending / cancelled / refunded).
 * Changing the status never re-sends anything to Meta.
 */
export function OrdersList({ contactId, tx, reloadKey }: OrdersListProps) {
  const { can } = usePermissions();
  const canEdit = can("contacts.update");
  const q = useFetch<ContactOrders>(`/contacts/${encodeURIComponent(contactId)}/orders`, { key: reloadKey });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const setStatus = async (id: string, status: string) => {
    setBusy(id);
    setError(null);
    try {
      await api.patch(`/orders/${encodeURIComponent(id)}`, { status });
      await q.refetch();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : tx("Could not update the order", "تعذّر تحديث الطلب"));
    } finally {
      setBusy(null);
    }
  };

  if (q.error && !q.data) return <div className="muted" style={{ fontSize: 12 }}>{q.error}</div>;
  if (!q.data) return <div className="muted" style={{ fontSize: 12 }}>{tx("Loading…", "جارٍ التحميل…")}</div>;
  const d = q.data;

  return (
    <div style={{ display: "grid", gap: 8 }}>
      {d.paidTotals.length > 0 && (
        <div style={{ fontSize: 12.5 }}>
          <span className="muted">{tx("Paid total: ", "إجمالي المدفوع: ")}</span>
          <bdi dir="ltr" style={{ fontWeight: 650 }}>
            {d.paidTotals.map((m) => `${m.currency} ${m.amount}`).join(" · ")}
          </bdi>
        </div>
      )}
      {d.items.length === 0 && <div className="muted" style={{ fontSize: 12 }}>{tx("No orders yet.", "لا طلبات بعد.")}</div>}
      {d.items.map((o) => (
        <div key={o.id} style={{ padding: "8px 10px", border: "1px solid var(--line-soft)", borderRadius: 8, display: "grid", gap: 4 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <bdi dir="ltr" style={{ fontWeight: 650, textDecoration: o.status === "cancelled" || o.status === "refunded" ? "line-through" : undefined }}>
              {`${o.currency} ${o.value}`}
            </bdi>
            {canEdit ? (
              <select
                aria-label={tx("Order status", "حالة الطلب")}
                value={o.status}
                disabled={busy === o.id}
                onChange={(e) => void setStatus(o.id, e.target.value)}
                style={{ fontSize: 12, background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 6, color: "var(--ink)" }}
              >
                {ORDER_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {orderStatusLabel(s, tx)}
                  </option>
                ))}
              </select>
            ) : (
              <span className="muted" style={{ fontSize: 12 }}>{orderStatusLabel(o.status, tx)}</span>
            )}
          </div>
          <div className="muted" style={{ fontSize: 11.5 }}>
            <bdi dir="ltr">{new Date(o.createdAt).toLocaleDateString("en-GB")}</bdi>
            {" · "}
            {o.ad ? <bdi>{o.ad.adName ?? o.ad.headline ?? tx("Ad", "إعلان")}</bdi> : tx("Direct (no ad)", "مباشر (بدون إعلان)")}
          </div>
          {o.note && <div style={{ fontSize: 12 }}><bdi>{o.note}</bdi></div>}
        </div>
      ))}
      {error && <div style={{ color: "var(--bad, #c53030)", fontSize: 12 }}>{error}</div>}
    </div>
  );
}
