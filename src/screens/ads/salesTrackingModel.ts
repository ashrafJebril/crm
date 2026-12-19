import type { Tx } from "@/lib/tx";

/**
 * respond.io parity — pure view-model for Sales tracking: the Meta Conversions
 * API settings form, the outbox monitor and the order forms (Record order,
 * a contact's orders). Unit-tested in salesTrackingModel.test.ts.
 */

export interface CapiSettingsDto {
  enabled: boolean;
  datasetId: string | null;
  hasToken: boolean;
  tokenSource: "settings" | "meta_ads" | null;
  leadStageKey: string | null;
  purchaseOnOrder: boolean;
  defaultCurrency: string;
  testEventCode: string | null;
  attributionWindowDays: number;
  updatedAt: string | null;
}

export interface CapiForm {
  enabled: boolean;
  datasetId: string;
  /** A new token typed by the user ("" = keep the stored one). */
  token: string;
  clearToken: boolean;
  leadStageKey: string;
  purchaseOnOrder: boolean;
  defaultCurrency: string;
  testEventCode: string;
  attributionWindowDays: number;
}

export const ATTRIBUTION_WINDOWS = [1, 7, 28] as const;
export const CURRENCIES = ["JOD", "USD", "SAR", "AED", "EGP", "ILS", "KWD", "QAR", "BHD", "OMR", "IQD", "EUR"] as const;

export function formFromDto(d: CapiSettingsDto): CapiForm {
  return {
    enabled: d.enabled,
    datasetId: d.datasetId ?? "",
    token: "",
    clearToken: false,
    leadStageKey: d.leadStageKey ?? "",
    purchaseOnOrder: d.purchaseOnOrder,
    defaultCurrency: d.defaultCurrency || "JOD",
    testEventCode: d.testEventCode ?? "",
    attributionWindowDays: d.attributionWindowDays,
  };
}

/** The PUT /settings/capi body: the token only when typed (write-only) or explicitly cleared. */
export function settingsBody(f: CapiForm): Record<string, unknown> {
  const body: Record<string, unknown> = {
    enabled: f.enabled,
    datasetId: f.datasetId.trim() || null,
    leadStageKey: f.leadStageKey || null,
    purchaseOnOrder: f.purchaseOnOrder,
    defaultCurrency: f.defaultCurrency.trim().toUpperCase(),
    testEventCode: f.testEventCode.trim() || null,
    attributionWindowDays: f.attributionWindowDays,
  };
  if (f.token.trim()) body.accessToken = f.token.trim();
  else if (f.clearToken) body.accessToken = null;
  return body;
}

/** Client-side checks mirroring the backend (null = OK). */
export function validateCapiForm(f: CapiForm, hasToken: boolean, tx: Tx): string | null {
  if (f.datasetId.trim() && !/^\d{5,32}$/.test(f.datasetId.trim())) return tx("The dataset ID is a number from Events Manager.", "معرّف مجموعة البيانات رقم من مدير الأحداث.");
  if (!/^[A-Za-z]{3}$/.test(f.defaultCurrency.trim())) return tx("Pick a 3-letter currency code.", "اختر رمز عملة من 3 أحرف.");
  if (f.testEventCode.trim() && !/^[A-Za-z0-9_-]{1,64}$/.test(f.testEventCode.trim()))
    return tx("The test event code has letters and digits only.", "رمز حدث الاختبار يحتوي على أحرف وأرقام فقط.");
  if (f.enabled && !f.datasetId.trim()) return tx("Add the dataset ID before turning it on.", "أضف معرّف مجموعة البيانات قبل التفعيل.");
  if (f.enabled && !hasToken && !f.token.trim()) return tx("Add an access token before turning it on.", "أضف رمز الوصول قبل التفعيل.");
  return null;
}

export type CapiStatus = "queued" | "sending" | "sent" | "failed" | "dead" | "skipped";

export function capiStatusView(status: string, tx: Tx): { text: string; tone: "ok" | "warn" | "bad" | "info" | "muted" } {
  switch (status) {
    case "sent": return { text: tx("Sent", "أُرسل"), tone: "ok" };
    case "queued": return { text: tx("Queued", "في الانتظار"), tone: "info" };
    case "sending": return { text: tx("Sending", "قيد الإرسال"), tone: "info" };
    case "failed": return { text: tx("Retrying", "إعادة المحاولة"), tone: "warn" };
    case "dead": return { text: tx("Failed", "فشل"), tone: "bad" };
    case "skipped": return { text: tx("Not sent", "لم يُرسل"), tone: "muted" };
    default: return { text: status, tone: "muted" };
  }
}

/** Why an event was not sent (the backend's skip reason keys). */
export function capiReasonText(reason: string | null | undefined, tx: Tx): string {
  switch (reason) {
    case "capi_disabled": return tx("Conversions API is off", "واجهة التحويلات متوقفة");
    case "no_dataset": return tx("No dataset ID", "لا يوجد معرّف مجموعة بيانات");
    case "no_token": return tx("No access token", "لا يوجد رمز وصول");
    case "no_conversation": return tx("No WhatsApp, Messenger or Instagram conversation", "لا توجد محادثة واتساب أو ماسنجر أو إنستغرام");
    case "unsupported_channel": return tx("Channel not supported by Meta", "القناة غير مدعومة من Meta");
    case "no_meta_identity": return tx("Contact has no Meta ID", "جهة الاتصال بلا معرّف Meta");
    case "no_page_id": return tx("Facebook Page ID unknown", "معرّف صفحة فيسبوك غير معروف");
    case "no_ig_account_id": return tx("Instagram account ID unknown", "معرّف حساب إنستغرام غير معروف");
    case "wa_not_from_ad": return tx("WhatsApp chat did not start from an ad (Meta rule)", "محادثة واتساب لم تبدأ من إعلان (شرط Meta)");
    case "wa_click_expired": return tx("More than 7 days after the WhatsApp ad click (Meta rule)", "مرّ أكثر من 7 أيام على نقرة إعلان واتساب (شرط Meta)");
    default: return reason ?? "";
  }
}

export const canRetry = (status: string) => status === "failed" || status === "dead" || status === "skipped";

export const ORDER_STATUSES = ["paid", "pending", "cancelled", "refunded"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export function orderStatusLabel(s: string, tx: Tx): string {
  switch (s) {
    case "paid": return tx("Paid", "مدفوع");
    case "pending": return tx("Pending", "قيد الانتظار");
    case "cancelled": return tx("Cancelled", "ملغى");
    case "refunded": return tx("Refunded", "مسترد");
    default: return s;
  }
}

/** Parses the order value typed by the user ("41.5", "41,5", "٤١٫٥"); null when invalid. */
export function parseOrderValue(raw: string): number | null {
  const ascii = raw
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٫,]/g, ".");
  if (!/^\d+(\.\d{1,3})?$/.test(ascii)) return null;
  const n = Number(ascii);
  return n > 0 && n <= 999_999_999 ? n : null;
}

/** The POST /orders body for the Record order dialog. */
export function orderBody(input: { contactId: string; conversationId?: string | null; value: number; currency: string; note: string }) {
  return {
    contactId: input.contactId,
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    value: input.value,
    currency: input.currency.trim().toUpperCase(),
    ...(input.note.trim() ? { note: input.note.trim() } : {}),
  };
}

/** Lifecycle stages from GET /lifecycle-stages (another workstream): tolerant of either array or {items} shapes. */
export function stageOptions(data: unknown): Array<{ key: string; name: string }> {
  const list = Array.isArray(data) ? data : Array.isArray((data as { items?: unknown })?.items) ? (data as { items: unknown[] }).items : [];
  return list
    .filter((s): s is { key: string; name?: string; archivedAt?: string | null } => !!s && typeof (s as { key?: unknown }).key === "string")
    .filter((s) => !s.archivedAt)
    .map((s) => ({ key: s.key, name: typeof s.name === "string" && s.name ? s.name : s.key }));
}
