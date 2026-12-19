import { useState, type CSSProperties } from "react";
import { api, ApiError } from "@/api/client";
import { useTweaks } from "@/tweaks/context";
import { makeTx } from "@/lib/tx";
import { usePermissions } from "@/auth/usePermissions";
import { canonicalStageKey, findStage, groupStages, stageLabel, stageName } from "@/screens/contacts/lifecycle";
import { Popover } from "../Popover";
import { useLifecycleStages } from "./useLifecycleStages";

export interface LifecycleMenuProps {
  contactId: string;
  /** The contact's stored lifecycle value (a stage key; "" / null = none). */
  value: string | null | undefined;
  /** Called with the new stage key (null = cleared) after the server accepted it. */
  onChange?: (key: string | null) => void;
  /** The conversation the change is made from (the timeline event lands there). */
  conversationId?: string | null;
  disabled?: boolean;
}

const ITEM: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  width: "100%",
  justifyContent: "flex-start",
  textAlign: "start",
};
const HEAD: CSSProperties = { fontSize: 10.5, color: "var(--ink-3)", textTransform: "uppercase", padding: "6px 6px 2px" };

/**
 * respond.io parity: the inbox lifecycle chip. Shows the current stage and
 * opens a menu of active stages, lost stages and "Clear"; picking one calls
 * `POST /contacts/:id/lifecycle` (history + timeline event + workflow trigger).
 */
export function LifecycleMenu({ contactId, value, onChange, conversationId, disabled }: LifecycleMenuProps) {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const { can } = usePermissions();
  const { stages } = useLifecycleStages();
  const [current, setCurrent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = current ?? (value || "");
  const key = shown ? canonicalStageKey(stages, shown) : "";
  const { active, lost } = groupStages(stages);
  const canEdit = can("contacts.update") && !disabled;
  const stage = findStage(stages, key);

  // A new value from the parent wins over the local optimistic copy.
  const [lastValue, setLastValue] = useState(value);
  if (lastValue !== value) {
    setLastValue(value);
    setCurrent(null);
  }

  const pick = async (next: string | null, close: () => void) => {
    close();
    if ((next ?? "") === key) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ to: string | null }>(`/contacts/${contactId}/lifecycle`, {
        key: next,
        ...(conversationId ? { conversationId } : {}),
      });
      setCurrent(res.to ?? "");
      onChange?.(res.to ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : tx("Could not change the stage", "تعذّر تغيير المرحلة"));
    } finally {
      setBusy(false);
    }
  };

  const item = (s: (typeof active)[number], close: () => void) => (
    <button
      key={s.key}
      type="button"
      role="menuitemradio"
      aria-checked={s.key === key}
      className={`btn sm ${s.key === key ? "primary" : "ghost"}`}
      style={ITEM}
      title={s.description ?? undefined}
      onClick={() => void pick(s.key, close)}
    >
      <span aria-hidden>{s.emoji ?? "•"}</span>
      <span dir="auto" style={{ flex: 1 }}>{stageName(tx, s)}</span>
      {s.isWon && <span className="muted" style={{ fontSize: 10 }}>{tx("won", "فوز")}</span>}
    </button>
  );

  return (
    <div style={{ display: "inline-flex", flexDirection: "column", gap: 2 }}>
      <Popover
        role="menu"
        ariaLabel={tx("Lifecycle stage", "مرحلة دورة الحياة")}
        title={stage?.description ?? undefined}
        disabled={!canEdit || busy}
        triggerClassName={`btn sm ${stage?.kind === "lost" ? "ghost" : ""}`}
        panelStyle={{ minWidth: 220, insetInlineStart: 0, insetInlineEnd: "auto" }}
        trigger={
          <span dir="auto" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            {key ? stageLabel(tx, stages, key) : tx("No stage", "بدون مرحلة")}
            <span aria-hidden style={{ fontSize: 9, opacity: 0.7 }}>▾</span>
          </span>
        }
      >
        {(close) => (
          <div role="none" style={{ display: "grid", gap: 2, maxHeight: 360, overflowY: "auto" }}>
            {!stages && <div className="muted" style={{ fontSize: 12, padding: 6 }}>{tx("Loading…", "جارٍ التحميل…")}</div>}
            {active.length > 0 && <div style={HEAD}>{tx("Lifecycle stages", "مراحل دورة الحياة")}</div>}
            {active.map((s) => item(s, close))}
            {lost.length > 0 && <div style={HEAD}>{tx("Lost stages", "مراحل الخسارة")}</div>}
            {lost.map((s) => item(s, close))}
            {key && (
              <button type="button" role="menuitem" className="btn sm ghost" style={{ ...ITEM, marginTop: 4 }} onClick={() => void pick(null, close)}>
                {tx("Clear stage", "إزالة المرحلة")}
              </button>
            )}
          </div>
        )}
      </Popover>
      {error && (
        <span role="alert" dir="auto" style={{ fontSize: 11, color: "var(--bad)" }}>
          {error}
        </span>
      )}
    </div>
  );
}
