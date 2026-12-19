import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "@/api/client";
import { useFetch } from "@/api/useFetch";
import { usePermissions } from "@/auth/usePermissions";
import { Toggle } from "@/components/Toggle";
import { useToast } from "@/components/Toast";
import { makeTx } from "@/lib/tx";
import { useTweaks } from "@/tweaks/context";
import {
  ATTRIBUTION_WINDOWS,
  canRetry,
  capiReasonText,
  capiStatusView,
  CURRENCIES,
  formFromDto,
  settingsBody,
  stageOptions,
  validateCapiForm,
  type CapiForm,
  type CapiSettingsDto,
} from "../ads/salesTrackingModel";
import { Field, inputStyle, SettingsCard } from "./form";

interface CapiEventRow {
  id: string;
  eventName: string;
  eventId: string;
  status: string;
  reason: string | null;
  error: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  responseCode: number | null;
  sentAt: string | null;
  createdAt: string;
  contactName: string | null;
  channel: string | null;
  value: number | null;
  currency: string | null;
}

interface TestResult {
  ok: boolean;
  status: number | null;
  response: unknown;
  error: string | null;
  synthetic: boolean;
}

const TONE_COLOR: Record<string, string> = {
  ok: "var(--ok, #1f9d55)",
  warn: "var(--warn, #b7791f)",
  bad: "var(--bad, #c53030)",
  info: "var(--info, #2b6cb0)",
  muted: "var(--ink-3)",
};

/**
 * respond.io parity — Settings → Sales tracking: the Meta Conversions API
 * (business messaging) settings and the recent events it sent, with Retry.
 * The access token is write-only: the page only ever learns whether one is saved.
 */
export function SalesTrackingTab() {
  const { t } = useTweaks();
  const tx = useMemo(() => makeTx(t.lang), [t.lang]);
  const { can } = usePermissions();
  const canView = can("connectors.view");
  const canManage = can("connectors.manage");
  const { toast } = useToast();

  const settings = useFetch<CapiSettingsDto>(canView ? "/settings/capi" : null);
  // Built by the lifecycle workstream; a 404 (not deployed yet) leaves a free-text key field.
  const stages = useFetch<unknown>(canView ? "/lifecycle-stages" : null, { staleMs: 60_000 });
  const stageList = stageOptions(stages.data);
  const [page, setPage] = useState(1);
  const events = useFetch<{ items: CapiEventRow[]; total: number; page: number; pageSize: number }>(
    canView ? `/capi/events?page=${page}&pageSize=20` : null,
    { pollMs: 30_000 },
  );

  const [form, setForm] = useState<CapiForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);

  useEffect(() => {
    if (settings.data && !form) setForm(formFromDto(settings.data));
  }, [settings.data, form]);

  if (!canView) {
    return <div className="muted" style={{ fontSize: 13 }}>{tx("You don't have permission to view sales tracking.", "ليست لديك صلاحية لعرض تتبّع المبيعات.")}</div>;
  }
  if (!form || !settings.data) {
    return settings.error ? <div className="muted">{settings.error}</div> : <div className="muted">{tx("Loading…", "جارٍ التحميل…")}</div>;
  }
  const dto = settings.data;
  const set = <K extends keyof CapiForm>(k: K, v: CapiForm[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const save = async () => {
    const msg = validateCapiForm(form, dto.hasToken && !form.clearToken, tx);
    if (msg) return setError(msg);
    setError(null);
    setSaving(true);
    try {
      const next = await api.put<CapiSettingsDto>("/settings/capi", settingsBody(form));
      settings.setData(next);
      setForm(formFromDto(next));
      toast(tx("Sales tracking saved", "تم حفظ تتبّع المبيعات"), "success");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : tx("Could not save", "تعذّر الحفظ"));
    } finally {
      setSaving(false);
    }
  };

  const sendTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      const res = await api.post<TestResult>("/settings/capi/test", { testEventCode: form.testEventCode.trim() || undefined });
      setTest(res);
    } catch (e) {
      setTest({ ok: false, status: e instanceof ApiError ? e.status : null, response: null, error: e instanceof ApiError ? e.message : "error", synthetic: false });
    } finally {
      setTesting(false);
    }
  };

  const retry = async (id: string) => {
    setRetrying(id);
    try {
      await api.post(`/capi/events/${encodeURIComponent(id)}/retry`);
      await events.refetch();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : tx("Retry failed", "فشلت إعادة المحاولة"), "error", e);
    } finally {
      setRetrying(null);
    }
  };

  const disabled = !canManage || saving;
  const tokenState = form.clearToken
    ? tx("Will be removed on save", "سيُحذف عند الحفظ")
    : dto.tokenSource === "settings"
      ? tx("Saved ✓ (hidden). Type a new one to replace it.", "محفوظ ✓ (مخفي). اكتب رمزًا جديدًا لاستبداله.")
      : dto.tokenSource === "meta_ads"
        ? tx("Using the Meta Ads connection token.", "يُستخدم رمز ربط إعلانات Meta.")
        : tx("Not saved yet.", "لم يُحفظ بعد.");

  return (
    <div>
      <SettingsCard
        title={tx("Meta Conversions API", "واجهة تحويلات Meta")}
        description={tx(
          "Send real purchases and qualified leads from your chats back to Meta, so your click-to-message ads optimize for sales. WhatsApp events need a chat that started from an ad, within 7 days of the click.",
          "أرسل المشتريات الحقيقية والعملاء المؤهلين من محادثاتك إلى Meta، لتتحسّن إعلانات النقر للمراسلة نحو المبيعات. أحداث واتساب تحتاج محادثة بدأت من إعلان وخلال 7 أيام من النقرة.",
        )}
        footer={
          canManage ? (
            <button type="button" className="btn primary" onClick={save} disabled={disabled}>
              {saving ? tx("Saving…", "جارٍ الحفظ…") : tx("Save", "حفظ")}
            </button>
          ) : undefined
        }
      >
        <Toggle on={form.enabled} onChange={(v) => set("enabled", v)} disabled={disabled} label={tx("Send events to Meta", "إرسال الأحداث إلى Meta")} />
        <Field label={tx("Dataset ID", "معرّف مجموعة البيانات")} hint={tx("Events Manager → your dataset → Settings. It must be connected to your Page / Instagram / WhatsApp.", "مدير الأحداث ← مجموعة البيانات ← الإعدادات. يجب أن تكون مربوطة بصفحتك / إنستغرام / واتساب.")}>
          <input style={inputStyle} dir="ltr" inputMode="numeric" value={form.datasetId} disabled={disabled} onChange={(e) => set("datasetId", e.target.value)} />
        </Field>
        <Field label={tx("Access token", "رمز الوصول")} hint={tokenState}>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              style={inputStyle}
              dir="ltr"
              type="password"
              autoComplete="new-password"
              placeholder={dto.tokenSource === "settings" ? "••••••••••••" : ""}
              value={form.token}
              disabled={disabled}
              onChange={(e) => setForm((f) => (f ? { ...f, token: e.target.value, clearToken: false } : f))}
            />
            {dto.tokenSource === "settings" && canManage && (
              <button type="button" className="btn ghost sm" onClick={() => setForm((f) => (f ? { ...f, token: "", clearToken: !f.clearToken } : f))}>
                {form.clearToken ? tx("Keep", "إبقاء") : tx("Remove", "حذف")}
              </button>
            )}
          </div>
        </Field>
        <Field label={tx("Send a Lead when the contact reaches", "أرسل Lead عندما تصل جهة الاتصال إلى")} hint={tx("One Lead per contact and ad click.", "حدث Lead واحد لكل جهة اتصال ونقرة إعلان.")}>
          {stageList.length > 0 ? (
            <select style={inputStyle} value={form.leadStageKey} disabled={disabled} onChange={(e) => set("leadStageKey", e.target.value)}>
              <option value="">{tx("Never", "أبدًا")}</option>
              {stageList.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.name}
                </option>
              ))}
            </select>
          ) : (
            <input style={inputStyle} dir="ltr" placeholder="hot_lead" value={form.leadStageKey} disabled={disabled} onChange={(e) => set("leadStageKey", e.target.value)} />
          )}
        </Field>
        <Toggle on={form.purchaseOnOrder} onChange={(v) => set("purchaseOnOrder", v)} disabled={disabled} label={tx("Send a Purchase when an order is recorded", "أرسل Purchase عند تسجيل طلب")} />
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <Field label={tx("Default currency", "العملة الافتراضية")}>
            <select style={inputStyle} value={form.defaultCurrency} disabled={disabled} onChange={(e) => set("defaultCurrency", e.target.value)}>
              {[...new Set([form.defaultCurrency, ...CURRENCIES])].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </Field>
          <Field label={tx("Attribution window", "نافذة الإسناد")} hint={tx("An order counts for the last ad clicked within this window.", "يُنسب الطلب لآخر إعلان نُقر ضمن هذه المدة.")}>
            <select style={inputStyle} value={form.attributionWindowDays} disabled={disabled} onChange={(e) => set("attributionWindowDays", Number(e.target.value))}>
              {ATTRIBUTION_WINDOWS.map((d) => (
                <option key={d} value={d}>
                  {d === 1 ? tx("1 day", "يوم واحد") : tx(`${d} days`, `${d} يومًا`)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label={tx("Test event code", "رمز حدث الاختبار")} hint={tx("From Events Manager → Test events (e.g. TEST12345).", "من مدير الأحداث ← اختبار الأحداث (مثل TEST12345).")}>
          <div style={{ display: "flex", gap: 8 }}>
            <input style={inputStyle} dir="ltr" value={form.testEventCode} disabled={disabled} onChange={(e) => set("testEventCode", e.target.value)} />
            {canManage && (
              <button type="button" className="btn sm" onClick={sendTest} disabled={testing || !dto.datasetId || !dto.hasToken || !form.testEventCode.trim()}>
                {testing ? tx("Sending…", "جارٍ الإرسال…") : tx("Send test event", "إرسال حدث اختبار")}
              </button>
            )}
          </div>
        </Field>
        {test && (
          <div
            role="status"
            style={{ padding: 10, borderRadius: 8, background: "var(--bg-2)", border: `1px solid ${test.ok ? TONE_COLOR.ok : TONE_COLOR.bad}`, fontSize: 12.5 }}
          >
            <div style={{ fontWeight: 600, color: test.ok ? TONE_COLOR.ok : TONE_COLOR.bad }}>
              {test.ok ? tx("Meta accepted the test event", "قبلت Meta حدث الاختبار") : tx("Meta rejected the test event", "رفضت Meta حدث الاختبار")}
              {test.status ? ` (${test.status})` : ""}
            </div>
            {test.synthetic && (
              <div className="muted" style={{ fontSize: 11.5 }}>
                {tx("No Meta conversation found yet, so a placeholder customer was used.", "لم تُوجد محادثة Meta بعد، لذلك استُخدم عميل تجريبي.")}
              </div>
            )}
            {test.error && <div dir="ltr">{test.error}</div>}
            {test.response != null && (
              <pre dir="ltr" className="mono" style={{ margin: "6px 0 0", whiteSpace: "pre-wrap", fontSize: 11 }}>
                {JSON.stringify(test.response, null, 2)}
              </pre>
            )}
          </div>
        )}
        {error && <div style={{ color: TONE_COLOR.bad, fontSize: 12.5 }}>{error}</div>}
      </SettingsCard>

      <SettingsCard title={tx("Recent events", "الأحداث الأخيرة")} description={tx("What was sent to Meta, what is retrying and why an event was not sent.", "ما أُرسل إلى Meta، وما يُعاد إرساله، وسبب عدم إرسال أي حدث.")}>
        {events.error && <div className="muted">{events.error}</div>}
        {events.data && events.data.items.length === 0 && <div className="muted" style={{ fontSize: 12.5 }}>{tx("No events yet.", "لا توجد أحداث بعد.")}</div>}
        {events.data && events.data.items.length > 0 && (
          <div style={{ overflowX: "auto" }}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>{tx("Event", "الحدث")}</th>
                  <th>{tx("Contact", "جهة الاتصال")}</th>
                  <th>{tx("Value", "القيمة")}</th>
                  <th>{tx("Status", "الحالة")}</th>
                  <th>{tx("When", "الوقت")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {events.data.items.map((r) => {
                  const st = capiStatusView(r.status, tx);
                  const why = r.status === "skipped" ? capiReasonText(r.reason, tx) : r.error;
                  return (
                    <tr key={r.id}>
                      <td>
                        <bdi>{r.eventName}</bdi>
                        {r.channel && <div className="muted" style={{ fontSize: 11 }}>{r.channel}</div>}
                      </td>
                      <td><bdi>{r.contactName ?? "—"}</bdi></td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <bdi dir="ltr">{r.value != null && r.currency ? `${r.currency} ${r.value}` : "—"}</bdi>
                      </td>
                      <td>
                        <span style={{ color: TONE_COLOR[st.tone], fontWeight: 600 }}>{st.text}</span>
                        {r.attempts > 0 && r.status !== "sent" && (
                          <span className="muted" style={{ fontSize: 11 }}> · {tx(`${r.attempts} tries`, `${r.attempts} محاولات`)}</span>
                        )}
                        {why && (
                          <div className="muted" style={{ fontSize: 11, maxWidth: 320 }} title={why}>
                            <bdi>{why}</bdi>
                          </div>
                        )}
                      </td>
                      <td className="muted" style={{ fontSize: 11.5, whiteSpace: "nowrap" }}>
                        <bdi dir="ltr">{new Date(r.sentAt ?? r.createdAt).toLocaleString(t.lang === "ar" ? "ar-u-nu-latn" : "en-US")}</bdi>
                      </td>
                      <td>
                        {canManage && canRetry(r.status) && (
                          <button type="button" className="btn ghost sm" disabled={retrying === r.id} onClick={() => retry(r.id)}>
                            {tx("Retry", "إعادة المحاولة")}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {events.data && events.data.total > events.data.pageSize && (
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button type="button" className="btn ghost sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              {tx("Newer", "الأحدث")}
            </button>
            <button type="button" className="btn ghost sm" disabled={page * events.data.pageSize >= events.data.total} onClick={() => setPage((p) => p + 1)}>
              {tx("Older", "الأقدم")}
            </button>
          </div>
        )}
      </SettingsCard>
    </div>
  );
}
