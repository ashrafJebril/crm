import { useEffect, useState } from "react";
import { useTweaks } from "@/tweaks/context";
import { makeTx } from "@/lib/tx";
import { bannersFor } from "@/screens/billing/billingModel";
import { useBillingStatus } from "@/screens/billing/useBillingStatus";

/**
 * SP-28 billing banner under the top bar, from GET /billing/status: a payment
 * due, counting down to the existing payment lock, for every member. It
 * cannot be dismissed.
 */
export function BillingBanner() {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const q = useBillingStatus();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const banners = bannersFor(q.data, now);
  if (banners.length === 0) return null;
  return (
    <div style={{ display: "grid", gap: 6, paddingInline: 24, paddingBlockStart: 8 }}>
      {banners.map((b) => (
        <div
          key={b.kind}
          role={b.tone === "bad" ? "alert" : "status"}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            paddingBlock: 8,
            paddingInline: 12,
            borderRadius: 8,
            fontSize: 13,
            border: `1px solid color-mix(in oklch, var(--${b.tone}) 45%, transparent)`,
            background: `color-mix(in oklch, var(--${b.tone}) 10%, var(--bg-1))`,
          }}
        >
          <span style={{ flex: 1 }}>{tx(b.text[0], b.text[1])}</span>
        </div>
      ))}
    </div>
  );
}
