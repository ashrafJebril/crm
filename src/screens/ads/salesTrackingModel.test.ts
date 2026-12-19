import { describe, expect, it } from "vitest";
import { makeTx } from "@/lib/tx";
import {
  canRetry,
  capiReasonText,
  capiStatusView,
  formFromDto,
  orderBody,
  orderStatusLabel,
  parseOrderValue,
  settingsBody,
  stageOptions,
  validateCapiForm,
  type CapiSettingsDto,
} from "./salesTrackingModel";

const en = makeTx("en");
const ar = makeTx("ar");
const ARABIC = /[؀-ۿ]/;

const dto: CapiSettingsDto = {
  enabled: true,
  datasetId: "123456789",
  hasToken: true,
  tokenSource: "settings",
  leadStageKey: "hot_lead",
  purchaseOnOrder: true,
  defaultCurrency: "JOD",
  testEventCode: null,
  attributionWindowDays: 7,
  updatedAt: null,
};

describe("CAPI settings form", () => {
  it("the token is write-only: sent only when typed, null only when cleared", () => {
    const f = formFromDto(dto);
    expect(f.token).toBe("");
    expect(settingsBody(f)).not.toHaveProperty("accessToken");
    expect(settingsBody({ ...f, token: "  EAAB123  " }).accessToken).toBe("EAAB123");
    expect(settingsBody({ ...f, clearToken: true }).accessToken).toBeNull();
    expect(settingsBody({ ...f, leadStageKey: "", testEventCode: " ", datasetId: "" })).toMatchObject({ leadStageKey: null, testEventCode: null, datasetId: null });
  });

  it("validates like the backend", () => {
    const f = formFromDto(dto);
    expect(validateCapiForm(f, true, en)).toBeNull();
    expect(validateCapiForm({ ...f, datasetId: "abc" }, true, en)).toMatch(/dataset/);
    expect(validateCapiForm({ ...f, defaultCurrency: "JO" }, true, en)).toMatch(/currency/);
    expect(validateCapiForm({ ...f, testEventCode: "bad code" }, true, en)).toMatch(/test event/);
    expect(validateCapiForm({ ...f, datasetId: "" }, true, en)).toMatch(/dataset ID before/);
    expect(validateCapiForm(f, false, en)).toMatch(/token/);
    expect(validateCapiForm({ ...f, token: "x" }, false, en)).toBeNull();
    expect(validateCapiForm({ ...f, datasetId: "abc" }, true, ar)).toMatch(ARABIC);
  });

  it("lifecycle stage options from GET /lifecycle-stages (array or {items}; archived hidden; 404 → none)", () => {
    expect(stageOptions([{ key: "lead", name: "عميل محتمل" }, { key: "old", name: "Old", archivedAt: "2026-01-01" }, { nope: 1 }])).toEqual([{ key: "lead", name: "عميل محتمل" }]);
    expect(stageOptions({ items: [{ key: "hot_lead" }] })).toEqual([{ key: "hot_lead", name: "hot_lead" }]);
    expect(stageOptions(null)).toEqual([]);
  });
});

describe("CAPI events monitor", () => {
  it("status labels, skip reasons and retry eligibility", () => {
    expect(capiStatusView("sent", en)).toEqual({ text: "Sent", tone: "ok" });
    expect(capiStatusView("dead", en).tone).toBe("bad");
    expect(capiStatusView("failed", ar).text).toMatch(ARABIC);
    for (const r of ["capi_disabled", "no_dataset", "no_token", "no_conversation", "unsupported_channel", "no_meta_identity", "no_page_id", "no_ig_account_id", "wa_not_from_ad", "wa_click_expired"]) {
      expect(capiReasonText(r, ar)).toMatch(ARABIC);
    }
    expect(capiReasonText("wa_click_expired", en)).toMatch(/7 days/);
    expect(capiReasonText(null, en)).toBe("");
    expect(["failed", "dead", "skipped"].every(canRetry)).toBe(true);
    expect(canRetry("sent") || canRetry("queued") || canRetry("sending")).toBe(false);
  });
});

describe("order forms", () => {
  it("parses values typed with Arabic digits or a comma", () => {
    expect(parseOrderValue("41.5")).toBe(41.5);
    expect(parseOrderValue("٤١٫٥")).toBe(41.5);
    expect(parseOrderValue("41,250")).toBe(41.25);
    expect(parseOrderValue("0")).toBeNull();
    expect(parseOrderValue("-3")).toBeNull();
    expect(parseOrderValue("1.2345")).toBeNull();
    expect(parseOrderValue("abc")).toBeNull();
  });

  it("builds the POST /orders body", () => {
    expect(orderBody({ contactId: "k1", conversationId: "cv1", value: 41.5, currency: "jod", note: "  2 pcs " })).toEqual({
      contactId: "k1",
      conversationId: "cv1",
      value: 41.5,
      currency: "JOD",
      note: "2 pcs",
    });
    expect(orderBody({ contactId: "k1", value: 1, currency: "USD", note: "" })).toEqual({ contactId: "k1", value: 1, currency: "USD" });
  });

  it("order status labels read naturally in Arabic", () => {
    for (const s of ["paid", "pending", "cancelled", "refunded"]) expect(orderStatusLabel(s, ar)).toMatch(ARABIC);
  });
});
