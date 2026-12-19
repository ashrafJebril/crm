import { useEffect, useState } from "react";
import { useTweaks } from "@/tweaks/context";
import { makeTx, type Tx } from "@/lib/tx";
import { api, ApiError } from "@/api/client";
import { useFetch } from "@/api/useFetch";
import { usePermissions, NO_PERMISSION_AR, NO_PERMISSION_EN } from "@/auth/usePermissions";
import { Badge } from "@/components/Badge";
import { SettingsCard, Field, inputStyle, StatusToast } from "./form";
import { groupStages, moveKey, stageName, type LifecycleStage } from "@/screens/contacts/lifecycle";
import { LIFECYCLE_STAGES_ALL_PATH, useInvalidateLifecycleStages } from "@/screens/inbox/parity/useLifecycleStages";

function errorText(e: unknown, tx: Tx): string {
  if (e instanceof ApiError) {
    if (e.status === 403) return tx(NO_PERMISSION_EN, NO_PERMISSION_AR);
    return e.message;
  }
  return tx("Request failed", "فشل الطلب");
}

interface Draft {
  name: string;
  emoji: string;
  description: string;
}

const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * respond.io parity (§6): the workspace's lifecycle stages. Two lists —
 * lifecycle (active) stages and lost stages — reordered with up/down; each
 * stage has an emoji, a name and a description the AI agent reads; exactly
 * one default (new contacts) and at most one won stage. Stages are archived,
 * never deleted, so contacts keep their value.
 */
export function LifecycleStagesTab() {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const { can, loading } = usePermissions();
  const canView = can("contacts.view");
  const canManage = can("settings.manage");
  const q = useFetch<LifecycleStage[]>(canView ? LIFECYCLE_STAGES_ALL_PATH : null);
  const invalidate = useInvalidateLifecycleStages();
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>({ name: "", emoji: "", description: "" });
  const [creating, setCreating] = useState({ name: "", emoji: "", description: "", kind: "active", key: "" });

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(id);
  }, [toast]);

  if (loading) return null;
  if (!canView) {
    return (
      <SettingsCard title={tx("Lifecycle stages", "مراحل دورة الحياة")}>
        <div className="muted" style={{ fontSize: 13 }}>{tx(NO_PERMISSION_EN, NO_PERMISSION_AR)}</div>
      </SettingsCard>
    );
  }

  const all = q.data ?? [];
  const { active, lost } = groupStages(all);
  const archived = all.filter((s) => s.archived);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      await Promise.all([q.refetch(), invalidate()]);
      if (ok) setToast(ok);
      return true;
    } catch (e) {
      setToast(errorText(e, tx));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const patch = (s: LifecycleStage, body: Record<string, unknown>, ok?: string) =>
    run(() => api.patch(`/lifecycle-stages/${s.id}`, body), ok);

  const move = (list: LifecycleStage[], s: LifecycleStage, dir: -1 | 1) => {
    const keys = moveKey(list.map((x) => x.key), s.key, dir);
    const order = list === active ? [...keys, ...lost.map((x) => x.key)] : [...active.map((x) => x.key), ...keys];
    void run(() => api.put("/lifecycle-stages/order", { keys: order }));
  };

  const archive = (s: LifecycleStage) => {
    if (
      !window.confirm(
        tx(
          `Archive "${s.name}"? It leaves the stage pickers; contacts in it keep the value and their history.`,
          `أرشفة "${stageName(tx, s)}"؟ ستختفي من قوائم المراحل، وتحتفظ جهات الاتصال بقيمتها وسجلها.`,
        ),
      )
    )
      return;
    void run(() => api.delete(`/lifecycle-stages/${s.id}`), tx("Stage archived", "تمت أرشفة المرحلة"));
  };

  const startEdit = (s: LifecycleStage) => {
    setEditing(s.id);
    setDraft({ name: s.name, emoji: s.emoji ?? "", description: s.description ?? "" });
  };

  const saveEdit = async (s: LifecycleStage) => {
    const ok = await patch(
      s,
      { name: draft.name.trim(), emoji: draft.emoji.trim() || null, description: draft.description.trim() || null },
      tx("Stage saved", "تم حفظ المرحلة"),
    );
    if (ok) setEditing(null);
  };

  const create = async () => {
    const key = creating.key.trim();
    const ok = await run(
      () =>
        api.post("/lifecycle-stages", {
          name: creating.name.trim(),
          emoji: creating.emoji.trim() || null,
          description: creating.description.trim() || null,
          kind: creating.kind,
          ...(key ? { key } : {}),
        }),
      tx("Stage added", "تمت إضافة المرحلة"),
    );
    if (ok) setCreating({ name: "", emoji: "", description: "", kind: creating.kind, key: "" });
  };

  const row = (s: LifecycleStage, i: number, list: LifecycleStage[]) => {
    const isEditing = editing === s.id;
    return (
      <div
        key={s.id}
        style={{
          display: "flex",
          gap: 8,
          alignItems: isEditing ? "flex-start" : "center",
          flexWrap: "wrap",
          padding: "8px 10px",
          border: "1px solid var(--line-soft)",
          borderRadius: 10,
        }}
      >
        {canManage && (
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <button type="button" className="btn ghost icon sm" disabled={busy || i === 0} aria-label={tx("Move up", "تحريك لأعلى")} onClick={() => move(list, s, -1)}>▲</button>
            <button type="button" className="btn ghost icon sm" disabled={busy || i === list.length - 1} aria-label={tx("Move down", "تحريك لأسفل")} onClick={() => move(list, s, 1)}>▼</button>
          </div>
        )}
        {isEditing ? (
          <div style={{ flex: "1 1 260px", display: "grid", gap: 6 }}>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                aria-label={tx("Emoji", "رمز تعبيري")}
                style={{ ...inputStyle, width: 56, textAlign: "center" }}
                value={draft.emoji}
                maxLength={16}
                onChange={(e) => setDraft({ ...draft, emoji: e.target.value })}
              />
              <input
                aria-label={tx("Name", "الاسم")}
                dir="auto"
                style={inputStyle}
                value={draft.name}
                maxLength={60}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </div>
            <textarea
              aria-label={tx("Description", "الوصف")}
              dir="auto"
              rows={2}
              style={{ ...inputStyle, height: "auto", padding: 8 }}
              placeholder={tx("When should a contact be in this stage? The AI agent reads this.", "متى تكون جهة الاتصال في هذه المرحلة؟ يقرأ الوكيل الذكي هذا الوصف.")}
              value={draft.description}
              maxLength={500}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
            <div style={{ display: "flex", gap: 6 }}>
              <button type="button" className="btn primary sm" disabled={busy || !draft.name.trim()} onClick={() => void saveEdit(s)}>
                {tx("Save", "حفظ")}
              </button>
              <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setEditing(null)}>
                {tx("Cancel", "إلغاء")}
              </button>
            </div>
          </div>
        ) : (
          <div style={{ flex: "1 1 200px", minWidth: 0 }}>
            <div dir="auto" style={{ fontWeight: 600, fontSize: 13 }}>
              <span aria-hidden style={{ marginInlineEnd: 6 }}>{s.emoji ?? "•"}</span>
              {stageName(tx, s)}
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              <span className="mono" dir="ltr">{s.key}</span>
              {s.description ? <span dir="auto"> · {s.description}</span> : null}
            </div>
          </div>
        )}
        {s.isDefault && <Badge kind="accent">{tx("Default", "افتراضية")}</Badge>}
        {s.isWon && <Badge kind="ok">{tx("Won", "فوز")}</Badge>}
        {canManage && !isEditing && (
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            <button type="button" className="btn ghost sm" disabled={busy} onClick={() => startEdit(s)}>{tx("Edit", "تعديل")}</button>
            {s.kind !== "lost" && !s.isDefault && (
              <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void patch(s, { isDefault: true }, tx("Default stage changed", "تم تغيير المرحلة الافتراضية"))}>
                {tx("Make default", "اجعلها افتراضية")}
              </button>
            )}
            {s.kind !== "lost" && (
              <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void patch(s, { isWon: !s.isWon })}>
                {s.isWon ? tx("Unmark won", "إلغاء الفوز") : tx("Mark as won", "اعتبرها مرحلة فوز")}
              </button>
            )}
            {!s.isDefault && (
              <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void patch(s, { kind: s.kind === "lost" ? "active" : "lost" })}>
                {s.kind === "lost" ? tx("Move to lifecycle", "انقل إلى المراحل") : tx("Move to lost", "انقل إلى الخسارة")}
              </button>
            )}
            <button
              type="button"
              className="btn ghost sm"
              disabled={busy || s.isDefault}
              title={s.isDefault ? tx("The default stage cannot be archived", "لا يمكن أرشفة المرحلة الافتراضية") : undefined}
              onClick={() => archive(s)}
            >
              {tx("Archive", "أرشفة")}
            </button>
          </div>
        )}
      </div>
    );
  };

  const keyOk = !creating.key.trim() || KEY_RE.test(creating.key.trim());
  return (
    <div>
      <SettingsCard
        title={tx("Lifecycle stages", "مراحل دورة الحياة")}
        description={tx(
          "The journey of a contact from first message to customer. New contacts start in the default stage.",
          "رحلة جهة الاتصال من أول رسالة حتى تصبح عميلًا. تبدأ جهات الاتصال الجديدة في المرحلة الافتراضية.",
        )}
      >
        {q.loading && !q.data ? <div className="muted">{tx("Loading…", "جارٍ التحميل…")}</div> : null}
        {q.error ? <div style={{ color: "var(--bad, #ef4444)" }}>{q.error}</div> : null}
        <div style={{ display: "grid", gap: 6 }}>{active.map((s, i) => row(s, i, active))}</div>
      </SettingsCard>

      <SettingsCard
        title={tx("Lost stages", "مراحل الخسارة")}
        description={tx(
          "Where contacts go when the deal is lost (for example: churned, not interested).",
          "المراحل التي تنتقل إليها جهات الاتصال عند خسارة الصفقة (مثل: متوقف، غير مهتم).",
        )}
      >
        {lost.length === 0 && <div className="muted" style={{ fontSize: 12 }}>{tx("No lost stages.", "لا توجد مراحل خسارة.")}</div>}
        <div style={{ display: "grid", gap: 6 }}>{lost.map((s, i) => row(s, i, lost))}</div>
      </SettingsCard>

      {canManage ? (
        <SettingsCard
          title={tx("Add a stage", "إضافة مرحلة")}
          footer={
            <button type="button" className="btn primary" disabled={busy || !creating.name.trim() || !keyOk} onClick={() => void create()}>
              {tx("Add stage", "إضافة المرحلة")}
            </button>
          }
        >
          <div style={{ display: "flex", gap: 8 }}>
            <Field label={tx("Emoji", "رمز")}>
              <input style={{ ...inputStyle, width: 64, textAlign: "center" }} value={creating.emoji} maxLength={16} onChange={(e) => setCreating({ ...creating, emoji: e.target.value })} />
            </Field>
            <div style={{ flex: 1 }}>
              <Field label={tx("Name", "الاسم")}>
                <input dir="auto" style={inputStyle} value={creating.name} maxLength={60} onChange={(e) => setCreating({ ...creating, name: e.target.value })} />
              </Field>
            </div>
          </div>
          <Field label={tx("Description (read by the AI agent)", "الوصف (يقرؤه الوكيل الذكي)")}>
            <textarea dir="auto" rows={2} style={{ ...inputStyle, height: "auto", padding: 8 }} value={creating.description} maxLength={500} onChange={(e) => setCreating({ ...creating, description: e.target.value })} />
          </Field>
          <Field label={tx("List", "القائمة")}>
            <select style={inputStyle} value={creating.kind} onChange={(e) => setCreating({ ...creating, kind: e.target.value })}>
              <option value="active">{tx("Lifecycle stage", "مرحلة دورة حياة")}</option>
              <option value="lost">{tx("Lost stage", "مرحلة خسارة")}</option>
            </select>
          </Field>
          <Field label={tx("Key (optional, latin — used by workflows and the API)", "المفتاح (اختياري، بأحرف لاتينية — تستخدمه الأتمتة والواجهة البرمجية)")}>
            <input dir="ltr" style={inputStyle} value={creating.key} placeholder="hot_lead" maxLength={40} onChange={(e) => setCreating({ ...creating, key: e.target.value.toLowerCase() })} aria-invalid={!keyOk} />
          </Field>
          {!keyOk && (
            <div style={{ fontSize: 12, color: "var(--bad)" }}>
              {tx("Lowercase latin letters, digits and _ ; start with a letter.", "أحرف لاتينية صغيرة وأرقام و _ ؛ ويبدأ بحرف.")}
            </div>
          )}
        </SettingsCard>
      ) : null}

      {archived.length > 0 && (
        <SettingsCard title={tx("Archived stages", "المراحل المؤرشفة")}>
          <div style={{ display: "grid", gap: 6 }}>
            {archived.map((s) => (
              <div key={s.id} style={{ display: "flex", gap: 8, alignItems: "center", opacity: 0.75 }}>
                <span dir="auto" style={{ flex: 1 }}>
                  {s.emoji ? `${s.emoji} ` : ""}
                  {stageName(tx, s)} <span className="mono muted" dir="ltr" style={{ fontSize: 11 }}>{s.key}</span>
                </span>
                {canManage && (
                  <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void patch(s, { archived: false }, tx("Stage restored", "تمت استعادة المرحلة"))}>
                    {tx("Restore", "استعادة")}
                  </button>
                )}
              </div>
            ))}
          </div>
        </SettingsCard>
      )}
      <StatusToast message={toast} />
    </div>
  );
}
