import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "@/api/client";
import { useFetch } from "@/api/useFetch";
import { usePermissions, NO_PERMISSION_AR, NO_PERMISSION_EN } from "@/auth/usePermissions";
import { makeTx, type Tx } from "@/lib/tx";
import { useTweaks } from "@/tweaks/context";
import { CLOSING_CATEGORIES_PATH, CONVERSATION_SETTINGS_PATH } from "@/screens/inbox/parity/CloseConversationDialog";
import { normalizeMode, type ClosingCategory, type ClosingNoteMode } from "@/screens/inbox/parity/CloseConversationDialog.model";
import { useLifecycleStages } from "@/screens/inbox/parity/useLifecycleStages";
import { ErrorRow, Field, SettingsCard, StatusToast, inputStyle } from "./form";
import {
  AUTO_CLOSE_MAX_MINUTES,
  AUTO_CLOSE_MIN_MINUTES,
  autoCloseError,
  durationToMinutes,
  minutesToDuration,
  type DurationUnit,
} from "./routingSettings.model";

interface ConversationSettings {
  autoCloseMinutes: number | null;
  closingNoteMode: ClosingNoteMode;
}

function errorText(e: unknown, tx: Tx): string {
  if (e instanceof ApiError) return e.status === 403 ? tx(NO_PERMISSION_EN, NO_PERMISSION_AR) : e.message;
  return tx("Request failed", "فشل الطلب");
}

const MODES: { value: ClosingNoteMode; en: string; ar: string; hintEn: string; hintAr: string }[] = [
  { value: "off", en: "Off", ar: "معطّلة", hintEn: "Close without notes.", hintAr: "الإغلاق بدون ملاحظات." },
  { value: "optional", en: "Optional", ar: "اختيارية", hintEn: "Offer a category and summary; neither is required.", hintAr: "عرض الفئة والملخص دون إلزام." },
  { value: "category_required", en: "Category required", ar: "الفئة إلزامية", hintEn: "A closing category is required.", hintAr: "يجب اختيار فئة إغلاق." },
  { value: "all_required", en: "Category and summary required", ar: "الفئة والملخص إلزاميان", hintEn: "Both a category and a summary are required.", hintAr: "يجب اختيار فئة وكتابة ملخص." },
];

const OUTCOMES: { value: string; en: string; ar: string }[] = [
  { value: "neutral", en: "Neutral", ar: "محايد" },
  { value: "won", en: "Won", ar: "ناجح" },
  { value: "lost", en: "Lost", ar: "خاسر" },
];

interface CategoryDraft {
  name: string;
  description: string;
  outcome: string;
  lostStageKey: string;
}
const EMPTY_DRAFT: CategoryDraft = { name: "", description: "", outcome: "neutral", lostStageKey: "" };

/**
 * respond.io parity: Settings → Conversations. Auto-close (after N minutes
 * with no message from the contact, 30 min .. 14 days), the closing-note mode
 * agents see when closing, and the closing categories (archived, never
 * deleted; a "lost" category can move the contact to a lost lifecycle stage).
 */
export function ConversationSettingsTab() {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const { can, loading } = usePermissions();
  const canView = can("conversations.view");
  const canEdit = can("settings.update");
  const settings = useFetch<ConversationSettings>(canView ? CONVERSATION_SETTINGS_PATH : null);
  const categories = useFetch<ClosingCategory[]>(canView ? `${CLOSING_CATEGORIES_PATH}?archived=1` : null);
  const { stages } = useLifecycleStages();
  const lostStages = useMemo(() => (stages ?? []).filter((s) => s.kind === "lost"), [stages]);

  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [autoOn, setAutoOn] = useState(false);
  const [value, setValue] = useState("24");
  const [unit, setUnit] = useState<DurationUnit>("hours");
  const [mode, setMode] = useState<ClosingNoteMode>("off");
  const [creating, setCreating] = useState<CategoryDraft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<CategoryDraft>(EMPTY_DRAFT);

  useEffect(() => {
    if (!settings.data) return;
    const m = settings.data.autoCloseMinutes;
    setAutoOn(m != null);
    const d = minutesToDuration(m ?? 1440);
    setValue(String(d.value));
    setUnit(d.unit);
    setMode(normalizeMode(settings.data.closingNoteMode));
  }, [settings.data]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(id);
  }, [toast]);

  if (loading) return null;
  if (!canView) {
    return (
      <SettingsCard title={tx("Conversations", "المحادثات")}>
        <div className="muted" style={{ fontSize: 13 }}>{tx(NO_PERMISSION_EN, NO_PERMISSION_AR)}</div>
      </SettingsCard>
    );
  }

  const durErr = autoOn ? autoCloseError(Number(value), unit) : null;
  const durMessage =
    durErr === "invalid"
      ? tx("Enter a positive number", "أدخل رقمًا موجبًا")
      : durErr === "too_short"
        ? tx("At least 30 minutes", "30 دقيقة على الأقل")
        : durErr === "too_long"
          ? tx("At most 14 days", "14 يومًا كحد أقصى")
          : null;

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setToast(ok);
      return true;
    } catch (e) {
      setError(errorText(e, tx));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveSettings = () =>
    run(async () => {
      const next = await api.patch<ConversationSettings>(CONVERSATION_SETTINGS_PATH, {
        autoCloseMinutes: autoOn ? durationToMinutes(Number(value), unit) : null,
        closingNoteMode: mode,
      });
      settings.setData(next);
    }, tx("Saved", "تم الحفظ"));

  const body = (d: CategoryDraft) => ({
    name: d.name.trim(),
    description: d.description.trim() || null,
    outcome: d.outcome,
    lostStageKey: d.outcome === "lost" && d.lostStageKey ? d.lostStageKey : null,
  });

  const createCategory = async () => {
    if (!creating.name.trim()) return;
    const ok = await run(() => api.post(CLOSING_CATEGORIES_PATH, body(creating)), tx("Category added", "تمت إضافة الفئة"));
    if (ok) {
      setCreating(EMPTY_DRAFT);
      await categories.refetch();
    }
  };
  const saveCategory = async (id: string) => {
    if (!draft.name.trim()) return;
    const ok = await run(() => api.patch(`${CLOSING_CATEGORIES_PATH}/${id}`, body(draft)), tx("Category saved", "تم حفظ الفئة"));
    if (ok) {
      setEditing(null);
      await categories.refetch();
    }
  };
  const setArchived = async (c: ClosingCategory, archived: boolean) => {
    const ok = await run(
      () => (archived ? api.delete(`${CLOSING_CATEGORIES_PATH}/${c.id}`) : api.patch(`${CLOSING_CATEGORIES_PATH}/${c.id}`, { archived: false })),
      archived ? tx("Category archived", "تمت أرشفة الفئة") : tx("Category restored", "تمت استعادة الفئة"),
    );
    if (ok) await categories.refetch();
  };

  const list = categories.data ?? [];
  const active = list.filter((c) => !c.archivedAt);
  const archived = list.filter((c) => c.archivedAt);
  const dirty =
    !!settings.data &&
    (mode !== normalizeMode(settings.data.closingNoteMode) ||
      (autoOn ? durationToMinutes(Number(value), unit) : null) !== settings.data.autoCloseMinutes);

  const categoryFields = (d: CategoryDraft, set: (d: CategoryDraft) => void) => (
    <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
      <Field label={tx("Name", "الاسم")}>
        <input dir="auto" style={inputStyle} value={d.name} maxLength={100} onChange={(e) => set({ ...d, name: e.target.value })} />
      </Field>
      <Field label={tx("Outcome", "النتيجة")}>
        <select style={inputStyle} value={d.outcome} onChange={(e) => set({ ...d, outcome: e.target.value })}>
          {OUTCOMES.map((o) => (
            <option key={o.value} value={o.value}>
              {tx(o.en, o.ar)}
            </option>
          ))}
        </select>
      </Field>
      {d.outcome === "lost" && (
        <Field label={tx("Move contact to stage", "نقل جهة الاتصال إلى مرحلة")} hint={tx("Optional. Skipped for won customers.", "اختياري. لا يُطبَّق على العملاء الناجحين.")}>
          <select style={inputStyle} value={d.lostStageKey} onChange={(e) => set({ ...d, lostStageKey: e.target.value })}>
            <option value="">{tx("Don't move", "بدون نقل")}</option>
            {lostStages.map((s) => (
              <option key={s.key} value={s.key}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label={tx("Description", "الوصف")}>
        <input dir="auto" style={inputStyle} value={d.description} maxLength={1000} onChange={(e) => set({ ...d, description: e.target.value })} />
      </Field>
    </div>
  );

  return (
    <>
      <ErrorRow message={error} />
      <SettingsCard
        title={tx("Auto-close conversations", "الإغلاق التلقائي للمحادثات")}
        description={tx(
          "Close open conversations when the contact has not replied for a while. Snoozed conversations are skipped.",
          "إغلاق المحادثات المفتوحة عندما لا يردّ العميل لفترة. المحادثات المؤجلة لا تُغلق.",
        )}
      >
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={autoOn} disabled={!canEdit} onChange={(e) => setAutoOn(e.target.checked)} />
          {tx("Close automatically", "أغلق تلقائيًا")}
        </label>
        {autoOn && (
          <Field
            label={tx("After no reply for", "بعد عدم الرد لمدة")}
            hint={durMessage ?? tx(`Between ${AUTO_CLOSE_MIN_MINUTES} minutes and ${AUTO_CLOSE_MAX_MINUTES / 1440} days`, `بين ${AUTO_CLOSE_MIN_MINUTES} دقيقة و${AUTO_CLOSE_MAX_MINUTES / 1440} يومًا`)}
          >
            <div style={{ display: "flex", gap: 8, maxWidth: 320 }}>
              <input
                type="number"
                min={1}
                style={{ ...inputStyle, borderColor: durErr ? "var(--bad)" : undefined }}
                value={value}
                disabled={!canEdit}
                aria-invalid={!!durErr}
                onChange={(e) => setValue(e.target.value)}
              />
              <select style={inputStyle} value={unit} disabled={!canEdit} onChange={(e) => setUnit(e.target.value as DurationUnit)}>
                <option value="minutes">{tx("minutes", "دقائق")}</option>
                <option value="hours">{tx("hours", "ساعات")}</option>
                <option value="days">{tx("days", "أيام")}</option>
              </select>
            </div>
          </Field>
        )}
      </SettingsCard>

      <SettingsCard
        title={tx("Closing notes", "ملاحظات الإغلاق")}
        description={tx("What agents fill in when they close a conversation.", "ما يملؤه الموظفون عند إغلاق المحادثة.")}
        footer={
          canEdit ? (
            <button type="button" className="btn primary" disabled={busy || !dirty || !!durErr} onClick={() => void saveSettings()}>
              {tx("Save", "حفظ")}
            </button>
          ) : undefined
        }
      >
        <div role="radiogroup" aria-label={tx("Closing notes", "ملاحظات الإغلاق")} style={{ display: "grid", gap: 8 }}>
          {MODES.map((m) => (
            <label key={m.value} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13 }}>
              <input type="radio" name="closingNoteMode" checked={mode === m.value} disabled={!canEdit} onChange={() => setMode(m.value)} />
              <span>
                <span style={{ fontWeight: 500 }}>{tx(m.en, m.ar)}</span>
                <span className="muted" style={{ display: "block", fontSize: 12 }}>
                  {tx(m.hintEn, m.hintAr)}
                </span>
              </span>
            </label>
          ))}
        </div>
      </SettingsCard>

      <SettingsCard
        title={tx("Closing categories", "فئات الإغلاق")}
        description={tx("Why a conversation ended. At least one stays active.", "سبب انتهاء المحادثة. تبقى فئة واحدة نشطة على الأقل.")}
      >
        {active.map((c) =>
          editing === c.id ? (
            <div key={c.id} style={{ display: "grid", gap: 8, padding: 10, border: "1px solid var(--line-soft)", borderRadius: 10 }}>
              {categoryFields(draft, setDraft)}
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button type="button" className="btn ghost sm" onClick={() => setEditing(null)} disabled={busy}>
                  {tx("Cancel", "إلغاء")}
                </button>
                <button type="button" className="btn primary sm" onClick={() => void saveCategory(c.id)} disabled={busy || !draft.name.trim()}>
                  {tx("Save", "حفظ")}
                </button>
              </div>
            </div>
          ) : (
            <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 0", borderBottom: "1px solid var(--line-soft)" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div dir="auto" style={{ fontSize: 13, fontWeight: 500 }}>
                  {c.name}{" "}
                  <span className="badge" style={{ fontSize: 10.5, marginInlineStart: 6 }}>
                    {tx(OUTCOMES.find((o) => o.value === c.outcome)?.en ?? c.outcome, OUTCOMES.find((o) => o.value === c.outcome)?.ar ?? c.outcome)}
                  </span>
                </div>
                {c.description && (
                  <div dir="auto" className="muted" style={{ fontSize: 12 }}>
                    {c.description}
                  </div>
                )}
              </div>
              {canEdit && (
                <>
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={busy}
                    onClick={() => {
                      setEditing(c.id);
                      setDraft({ name: c.name, description: c.description ?? "", outcome: c.outcome, lostStageKey: c.lostStageKey ?? "" });
                    }}
                  >
                    {tx("Edit", "تعديل")}
                  </button>
                  <button type="button" className="btn ghost sm" disabled={busy || active.length <= 1} onClick={() => void setArchived(c, true)}>
                    {tx("Archive", "أرشفة")}
                  </button>
                </>
              )}
            </div>
          ),
        )}
        {active.length === 0 && !categories.loading && <div className="muted" style={{ fontSize: 13 }}>{tx("No categories yet", "لا توجد فئات بعد")}</div>}
        {canEdit && (
          <div style={{ display: "grid", gap: 8, paddingTop: 6 }}>
            {categoryFields(creating, setCreating)}
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="button" className="btn primary sm" disabled={busy || !creating.name.trim()} onClick={() => void createCategory()}>
                + {tx("Add category", "إضافة فئة")}
              </button>
            </div>
          </div>
        )}
        {archived.length > 0 && (
          <details>
            <summary className="muted" style={{ fontSize: 12, cursor: "pointer" }}>
              {tx(`Archived (${archived.length})`, `المؤرشفة (${archived.length})`)}
            </summary>
            {archived.map((c) => (
              <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "4px 0" }}>
                <span dir="auto" className="muted" style={{ flex: 1, fontSize: 13 }}>
                  {c.name}
                </span>
                {canEdit && (
                  <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void setArchived(c, false)}>
                    {tx("Restore", "استعادة")}
                  </button>
                )}
              </div>
            ))}
          </details>
        )}
      </SettingsCard>
      <StatusToast message={toast} />
    </>
  );
}
