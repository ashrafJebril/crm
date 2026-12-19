import {
  deriveRunSubjects,
  exitConditionsOf,
  mapWebhookVariables,
  matchesTriggerConfig,
  readBodyPath,
  validateSettings,
  validateTriggerConfig,
} from "./workflow-trigger-match";

describe("deriveRunSubjects", () => {
  it.each([
    ["contact + conversation", { contact: { id: "c1" }, conversation: { id: "v1" } }, { contactId: "c1", conversationId: "v1" }],
    ["conversation.contactId", { conversation: { id: "v1", contactId: "c2" } }, { contactId: "c2", conversationId: "v1" }],
    ["ticket payload", { ticket: { id: "t1", contactId: "c3", conversationId: "v3" } }, { contactId: "c3", conversationId: "v3" }],
    ["ticket with nested contact", { ticket: { id: "t1", contact: { id: "c4" } } }, { contactId: "c4", conversationId: null }],
    ["appointment payload", { appointment: { id: "a1", contactId: "c5" } }, { contactId: "c5", conversationId: null }],
    ["order payload", { order: { id: "o1", contactId: "c6", conversationId: "v6" } }, { contactId: "c6", conversationId: "v6" }],
    ["flat ids (webhook/test)", { contactId: "c7", conversationId: "v7" }, { contactId: "c7", conversationId: "v7" }],
    ["schedule (no subject)", { firedAt: "x" }, { contactId: null, conversationId: null }],
    ["empty ids are ignored", { contact: { id: "" } }, { contactId: null, conversationId: null }],
  ])("%s", (_n, payload, expected) => {
    expect(deriveRunSubjects(payload)).toEqual(expected);
  });
  it("tolerates null", () => expect(deriveRunSubjects(null)).toEqual({ contactId: null, conversationId: null }));
});

describe("matchesTriggerConfig", () => {
  const m = (triggerType: string, triggerConfig: unknown, payload: Record<string, unknown>, id = "wf1") =>
    matchesTriggerConfig({ id, triggerType, triggerConfig }, payload);

  it("ticket_stage_changed keeps its stageId filter", () => {
    expect(m("ticket_stage_changed", { stageId: "s1" }, { ticket: { stageId: "s1" } })).toBe(true);
    expect(m("ticket_stage_changed", { stageId: "s1" }, { ticket: { stageId: "s2" } })).toBe(false);
    expect(m("ticket_stage_changed", {}, { ticket: { stageId: "s2" } })).toBe(true);
  });

  it("conversation_opened filters by source (empty = all)", () => {
    expect(m("conversation_opened", { sources: ["contact", "ad"] }, { source: "ad" })).toBe(true);
    expect(m("conversation_opened", { sources: ["contact"] }, { source: "user" })).toBe(false);
    expect(m("conversation_opened", { sources: [] }, { source: "user" })).toBe(true);
    expect(m("conversation_opened", null, { source: "user" })).toBe(true);
  });

  it("conversation_closed filters by source and category (string or {name}, case-insensitive)", () => {
    expect(m("conversation_closed", { categoryNames: ["Lost"] }, { source: "user", category: "lost" })).toBe(true);
    expect(m("conversation_closed", { categoryNames: ["Lost"] }, { source: "user", category: { name: "LOST" } })).toBe(true);
    expect(m("conversation_closed", { categoryNames: ["Lost"] }, { source: "user", category: "Won" })).toBe(false);
    expect(m("conversation_closed", { categoryNames: ["Lost"] }, { source: "user" })).toBe(false);
    expect(m("conversation_closed", { sources: ["auto_close"] }, { source: "user", category: "Lost" })).toBe(false);
  });

  it("contact_tag_updated filters by tags and action", () => {
    expect(m("contact_tag_updated", { tags: ["VIP"], action: "added" }, { tag: "vip", action: "added" })).toBe(true);
    expect(m("contact_tag_updated", { tags: ["VIP"], action: "added" }, { tag: "vip", action: "removed" })).toBe(false);
    expect(m("contact_tag_updated", { tags: ["VIP"], action: "any" }, { tag: "vip", action: "removed" })).toBe(true);
    expect(m("contact_tag_updated", { tags: ["VIP"] }, { tag: "other", action: "added" })).toBe(false);
    expect(m("contact_tag_updated", {}, { tag: { name: "x" }, action: "added" })).toBe(true);
  });

  it("contact_field_updated filters by field keys", () => {
    expect(m("contact_field_updated", { fields: ["email", "city"] }, { field: "city" })).toBe(true);
    expect(m("contact_field_updated", { fields: ["email"] }, { field: "city" })).toBe(false);
  });

  it("lifecycle_updated filters by stage and the 'cleared' option", () => {
    expect(m("lifecycle_updated", { stages: ["customer"] }, { from: "lead", to: "customer" })).toBe(true);
    expect(m("lifecycle_updated", { stages: ["customer"] }, { from: "lead", to: "hot_lead" })).toBe(false);
    expect(m("lifecycle_updated", { stages: [] }, { from: "lead", to: "hot_lead" })).toBe(true);
    expect(m("lifecycle_updated", { stages: [] }, { from: "lead", to: null })).toBe(false);
    expect(m("lifecycle_updated", { includeCleared: true }, { from: "lead", to: null })).toBe(true);
  });

  it("click_to_chat_ad filters by ad id (empty = all ads)", () => {
    expect(m("click_to_chat_ad", { adIds: ["123"] }, { ad: { id: "123" } })).toBe(true);
    expect(m("click_to_chat_ad", { adIds: ["123"] }, { ad: { id: "999" } })).toBe(false);
    expect(m("click_to_chat_ad", { adIds: [] }, { ad: { id: "999" } })).toBe(true);
  });

  it("order_created filters by minimum value", () => {
    expect(m("order_created", { minValue: 50 }, { order: { value: 50 } })).toBe(true);
    expect(m("order_created", { minValue: "50" }, { order: { value: 49.99 } })).toBe(false);
    expect(m("order_created", { minValue: "" }, { order: { value: 1 } })).toBe(true);
    expect(m("order_created", { minValue: 10 }, { order: {} })).toBe(false);
  });

  it("message_received filters by channel and keywords (contains, case-insensitive)", () => {
    const p = { conversation: { channel: "whatsapp" }, message: { body: "Hi, what is the PRICE?" } };
    expect(m("message_received", { channels: ["whatsapp"], keywords: ["price", "سعر"] }, p)).toBe(true);
    expect(m("message_received", { channels: ["instagram"] }, p)).toBe(false);
    expect(m("message_received", { keywords: ["refund"] }, p)).toBe(false);
    expect(m("message_received", { keywords: ["سعر"] }, { ...p, message: { body: "كم السعر؟" } })).toBe(true);
    expect(m("message_received", { keywords: ["خصم"] }, { ...p, message: { body: "كم السعر؟" } })).toBe(false);
    expect(m("message_received", {}, p)).toBe(true);
  });

  it("manual and shortcut runs only start the targeted workflow", () => {
    expect(m("manual", {}, { workflowId: "wf1" })).toBe(true);
    expect(m("manual", {}, { workflowId: "wf2" })).toBe(false);
    expect(m("manual", {}, {})).toBe(false);
    expect(m("shortcut", {}, { shortcut: { id: "wf1" } })).toBe(true);
    expect(m("shortcut", {}, { shortcut: { id: "wf9" } })).toBe(false);
  });

  it("generic conditions apply to every trigger (all / any)", () => {
    const cfg = { conditions: [{ path: "contact.name", operator: "contains", value: "sa" }, { path: "source", operator: "equals", value: "api" }] };
    expect(m("contact_created", cfg, { contact: { name: "Sara" }, source: "ui" })).toBe(false);
    expect(m("contact_created", { ...cfg, conditionsMatch: "any" }, { contact: { name: "Sara" }, source: "ui" })).toBe(true);
    expect(m("conversation_opened", { sources: ["contact"], ...cfg, conditionsMatch: "any" }, { source: "user", contact: { name: "Sara" } })).toBe(false);
  });

  it("unknown / legacy triggers match by default", () => {
    expect(m("contact_created", {}, {})).toBe(true);
    expect(m("sale_completed", { anything: 1 }, {})).toBe(true);
  });
});

describe("webhook helpers", () => {
  const body = { data: { customer: { email: "A@x.io", phones: ["+962 7"] } }, total: 9 };
  it("reads $.paths, plain paths and array indexes", () => {
    expect(readBodyPath(body, "$.data.customer.email")).toBe("A@x.io");
    expect(readBodyPath(body, "data.customer.phones[0]")).toBe("+962 7");
    expect(readBodyPath(body, "body.total")).toBe(9);
    expect(readBodyPath(body, "$.missing.x")).toBeUndefined();
  });
  it("maps up to 10 variables and skips bad names / missing values", () => {
    const mappings = [
      { path: "$.total", var: "total" },
      { path: "$.data.customer.email", var: "email" },
      { path: "$.nope", var: "gone" },
      { path: "$.total", var: "1bad" },
      ...Array.from({ length: 12 }, (_, i) => ({ path: "$.total", var: `v${i}` })),
    ];
    const vars = mapWebhookVariables(body, mappings);
    expect(vars.total).toBe(9);
    expect(vars.email).toBe("A@x.io");
    expect("gone" in vars).toBe(false);
    expect("1bad" in vars).toBe(false);
    expect(Object.keys(vars).length).toBeLessThanOrEqual(10);
    expect(mapWebhookVariables(body, undefined)).toEqual({});
  });
});

describe("validateTriggerConfig / validateSettings", () => {
  it("accepts every documented shape", () => {
    expect(() => validateTriggerConfig("conversation_closed", { sources: ["user"], categoryNames: ["Lost"] })).not.toThrow();
    expect(() => validateTriggerConfig("contact_tag_updated", { tags: ["a"], action: "removed" })).not.toThrow();
    expect(() => validateTriggerConfig("lifecycle_updated", { stages: [], includeCleared: true })).not.toThrow();
    expect(() => validateTriggerConfig("order_created", { minValue: 10 })).not.toThrow();
    expect(() => validateTriggerConfig("webhook", { identifier: { type: "email", path: "$.email" }, variables: [{ path: "$.a", var: "a" }] })).not.toThrow();
    expect(validateTriggerConfig("contact_created", undefined)).toEqual({});
  });
  it.each([
    ["conversation_opened", { sources: "contact" }, /sources/],
    ["contact_tag_updated", { action: "toggled" }, /action/],
    ["lifecycle_updated", { includeCleared: "yes" }, /includeCleared/],
    ["order_created", { minValue: "abc" }, /minValue/],
    ["contact_created", { conditions: [{ path: "", operator: "equals" }] }, /path/],
    ["contact_created", { conditions: Array.from({ length: 11 }, () => ({ path: "a", operator: "exists" })) }, /at most 10/],
    ["contact_created", { conditionsMatch: "either" }, /conditionsMatch/],
    ["webhook", { identifier: { type: "name", path: "$.a" } }, /identifier.type/],
    ["webhook", { identifier: { type: "id", path: "" } }, /identifier.path/],
    ["webhook", { variables: [{ path: "$.a", var: "has space" }] }, /var/],
    ["webhook", { variables: Array.from({ length: 11 }, (_, i) => ({ path: "$.a", var: `v${i}` })) }, /at most 10/],
  ])("%s rejects %j", (type, cfg, err) => {
    expect(() => validateTriggerConfig(type, cfg)).toThrow(err);
  });

  it("settings: booleans + exit conditions (same model as Branch)", () => {
    expect(validateSettings({ allowManualStop: true, oncePerContact: false, exitConditions: { match: "any", conditions: [{ category: "tag", operator: "has_any", value: ["stop"] }] } })).toBeTruthy();
    expect(() => validateSettings({ allowManualStop: "yes" })).toThrow(/allowManualStop/);
    expect(() => validateSettings({ exitConditions: { match: "all", conditions: [{ category: "bad", operator: "equals", value: 1 }] } })).toThrow(/category/);
    expect(validateSettings(null)).toEqual({});
    expect(exitConditionsOf({ exitConditions: { match: "all", conditions: [] } })).toBeNull();
    expect(exitConditionsOf({})).toBeNull();
  });
});
