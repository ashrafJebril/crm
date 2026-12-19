import {
  BranchCondition,
  BranchFacts,
  compareValues,
  evaluateBranchCondition,
  evaluateGroup,
  factsNeeded,
  matchPayloadConditions,
  pickBranch,
  validateCondition,
  validateGroup,
} from "./workflow-branch";

const NOW = new Date("2026-12-19T12:00:00Z");
const facts = (over: Partial<BranchFacts> = {}): BranchFacts => ({
  context: { trigger: { message: { body: "Hello" } }, steps: { s1: { status: 200 } }, vars: { city: "Amman", score: 7 } },
  contact: { fields: { name: "Sara", email: "s@x.io", vip_level: 3, birthday: "1990-05-01" }, tags: ["VIP", "lead"], lifecycle: "hot_lead" },
  conversation: {
    status: "open",
    assigneeId: "u1",
    assigneeOnline: true,
    channel: "whatsapp",
    lastIncomingAt: new Date(NOW.getTime() - 30 * 60_000),
    lastOutgoingAt: new Date(NOW.getTime() - 3 * 3_600_000),
  },
  lastChannel: "instagram",
  now: NOW,
  ...over,
});
const c = (x: Partial<BranchCondition> & Pick<BranchCondition, "category" | "operator">): BranchCondition => x as BranchCondition;

describe("compareValues", () => {
  it.each([
    ["equals is case-insensitive and trimmed", "VIP ", "equals", "vip", undefined, true],
    ["not_equals", "a", "not_equals", "b", undefined, true],
    ["contains", "Hello world", "contains", "WORLD", undefined, true],
    ["contains with an empty needle is false", "abc", "contains", "", undefined, false],
    ["not_contains", "abc", "not_contains", "z", undefined, true],
    ["gt numeric", "10", "gt", 9, undefined, true],
    ["gt Arabic-Indic digits", "١٠", "gt", "9", undefined, true],
    ["lt numeric", 3, "lt", "4", undefined, true],
    ["gt on dates", "2026-12-20", "gt", "2026-12-19", undefined, true],
    ["between inclusive", 5, "between", 5, 10, true],
    ["between outside", 11, "between", 5, 10, false],
    ["exists", "x", "exists", undefined, undefined, true],
    ["exists empty string", " ", "exists", undefined, undefined, false],
    ["not_exists null", null, "not_exists", undefined, undefined, true],
    ["before", "2026-01-01", "before", "2026-06-01", undefined, true],
    ["after", "2026-07-01T10:00:00Z", "after", "2026-06-01", undefined, true],
    ["before with a non-date is false", "soon", "before", "2026-06-01", undefined, false],
    ["equals numeric 7 vs '7.0'", 7, "equals", "7.0", undefined, true],
  ] as const)("%s", (_n, actual, op, value, value2, expected) => {
    expect(compareValues(actual, op, value, value2)).toBe(expected);
  });

  it("array membership and has_any / has_all / has_none", () => {
    const tags = ["VIP", "lead"];
    expect(compareValues(tags, "equals", "vip")).toBe(true);
    expect(compareValues(tags, "has_any", ["x", "LEAD"])).toBe(true);
    expect(compareValues(tags, "has_all", ["vip", "lead"])).toBe(true);
    expect(compareValues(tags, "has_all", ["vip", "x"])).toBe(false);
    expect(compareValues(tags, "has_all", [])).toBe(false);
    expect(compareValues(tags, "has_none", ["x"])).toBe(true);
    expect(compareValues(tags, "has_none", ["vip"])).toBe(false);
    expect(compareValues("lead", "has_any", ["lead", "customer"])).toBe(true);
  });
});

describe("evaluateBranchCondition (live facts)", () => {
  it("contact fields: standard and custom", () => {
    expect(evaluateBranchCondition(c({ category: "contact_field", field: "name", operator: "equals", value: "sara" }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "contact_field", field: "vip_level", operator: "gt", value: 2 }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "contact_field", field: "custom:vip_level", operator: "lt", value: 2 }), facts())).toBe(false);
    expect(evaluateBranchCondition(c({ category: "contact_field", field: "phone", operator: "not_exists" }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "contact_field", field: "lifecycle", operator: "equals", value: "hot_lead" }), facts())).toBe(true);
  });

  it("tags and lifecycle", () => {
    expect(evaluateBranchCondition(c({ category: "tag", operator: "has_any", value: ["vip"] }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "tag", operator: "has_none", value: ["vip"] }), facts())).toBe(false);
    expect(evaluateBranchCondition(c({ category: "tag", operator: "not_exists" }), facts({ contact: { fields: {}, tags: [], lifecycle: null } }))).toBe(true);
    expect(evaluateBranchCondition(c({ category: "lifecycle", operator: "has_any", value: ["customer", "hot_lead"] }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "lifecycle", operator: "not_exists" }), facts({ contact: null }))).toBe(true);
  });

  it("variables and step outputs", () => {
    expect(evaluateBranchCondition(c({ category: "variable", field: "vars.city", operator: "equals", value: "amman" }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "variable", field: "steps.s1.status", operator: "between", value: 200, value2: 299 }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "variable", field: "trigger.message.body", operator: "contains", value: "hell" }), facts())).toBe(true);
  });

  it("assignee status", () => {
    expect(evaluateBranchCondition(c({ category: "assignee", operator: "equals", value: "assigned" }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "assignee", operator: "equals", value: "online" }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "assignee", operator: "equals", value: "offline" }), facts())).toBe(false);
    expect(evaluateBranchCondition(c({ category: "assignee", operator: "not_equals", value: "unassigned" }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "assignee", operator: "equals", value: "u1" }), facts())).toBe(true);
    const unassigned = facts({ conversation: { ...facts().conversation!, assigneeId: null } });
    expect(evaluateBranchCondition(c({ category: "assignee", operator: "equals", value: "unassigned" }), unassigned)).toBe(true);
    expect(evaluateBranchCondition(c({ category: "assignee", operator: "equals", value: "online" }), unassigned)).toBe(false);
  });

  it("last interacted channel prefers the contact's last conversation", () => {
    expect(evaluateBranchCondition(c({ category: "last_channel", operator: "equals", value: "instagram" }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "last_channel", operator: "equals", value: "whatsapp" }), facts({ lastChannel: null }))).toBe(true);
  });

  it("time since last incoming / outgoing message", () => {
    expect(evaluateBranchCondition(c({ category: "last_incoming", operator: "lt", value: 60, unit: "minutes" }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "last_outgoing", operator: "gt", value: 2, unit: "hours" }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "last_outgoing", operator: "between", value: 1, value2: 2, unit: "days" }), facts())).toBe(false);
    const none = facts({ conversation: { ...facts().conversation!, lastIncomingAt: null } });
    expect(evaluateBranchCondition(c({ category: "last_incoming", operator: "not_exists" }), none)).toBe(true);
    expect(evaluateBranchCondition(c({ category: "last_incoming", operator: "gt", value: 1 }), none)).toBe(false);
  });

  it("conversation status", () => {
    expect(evaluateBranchCondition(c({ category: "conversation_status", operator: "equals", value: "open" }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "conversation_status", operator: "not_equals", value: "closed" }), facts())).toBe(true);
    expect(evaluateBranchCondition(c({ category: "conversation_status", operator: "equals", value: "open" }), facts({ conversation: null }))).toBe(false);
  });
});

describe("groups and branches", () => {
  const yes = c({ category: "tag", operator: "has_any", value: ["vip"] });
  const no = c({ category: "lifecycle", operator: "equals", value: "customer" });

  it("all / any", () => {
    expect(evaluateGroup({ match: "all", conditions: [yes, no] }, facts())).toBe(false);
    expect(evaluateGroup({ match: "any", conditions: [yes, no] }, facts())).toBe(true);
    expect(evaluateGroup({ match: "all", conditions: [] }, facts())).toBe(true);
    expect(evaluateGroup({ match: "any", conditions: [] }, facts())).toBe(false);
  });

  it("picks the first matching branch; an empty branch never matches; none → else (null)", () => {
    const branches = [
      { id: "b0", label: "Empty", match: "all" as const, conditions: [] },
      { id: "b1", label: "Customer", match: "all" as const, conditions: [no] },
      { id: "b2", label: "VIP", match: "any" as const, conditions: [no, yes] },
      { id: "b3", label: "VIP too", match: "all" as const, conditions: [yes] },
    ];
    expect(pickBranch(branches, facts())?.id).toBe("b2");
    expect(pickBranch(branches.slice(0, 2), facts())).toBeNull();
  });

  it("knows which live facts the conditions need", () => {
    expect(factsNeeded([yes])).toEqual({ contact: true, conversation: false });
    expect(factsNeeded([c({ category: "assignee", operator: "equals", value: "online" })])).toEqual({ contact: false, conversation: true });
    expect(factsNeeded([c({ category: "variable", field: "vars.x", operator: "exists" })])).toEqual({ contact: false, conversation: false });
  });
});

describe("payload conditions (generic trigger conditions)", () => {
  const payload = { source: "contact", message: { body: "I want a price" }, order: { value: 120 } };
  it("matches all / any over payload paths ($. and trigger. prefixes allowed)", () => {
    const conds = [
      { path: "$.message.body", operator: "contains" as const, value: "price" },
      { path: "trigger.order.value", operator: "gt" as const, value: 100 },
    ];
    expect(matchPayloadConditions(conds, "all", payload)).toBe(true);
    expect(matchPayloadConditions([...conds, { path: "source", operator: "equals" as const, value: "user" }], "all", payload)).toBe(false);
    expect(matchPayloadConditions([...conds, { path: "source", operator: "equals" as const, value: "user" }], "any", payload)).toBe(true);
    expect(matchPayloadConditions([], "all", payload)).toBe(true);
    expect(matchPayloadConditions(undefined, undefined, payload)).toBe(true);
  });
});

describe("validation", () => {
  it("accepts a valid condition and group", () => {
    expect(() => validateGroup({ match: "all", conditions: [{ category: "tag", operator: "has_any", value: ["a"] }] }, "g")).not.toThrow();
  });
  it.each([
    [{ category: "nope", operator: "equals", value: "x" }, /category/],
    [{ category: "tag", operator: "nope", value: "x" }, /operator/],
    [{ category: "contact_field", operator: "equals", value: "x" }, /field/],
    [{ category: "tag", operator: "has_any", value: "a" }, /list/],
    [{ category: "variable", field: "vars.x", operator: "between", value: 1 }, /value2/],
    [{ category: "variable", field: "vars.x", operator: "equals" }, /value/],
    [{ category: "last_incoming", operator: "gt", value: 1, unit: "weeks" }, /unit/],
  ])("rejects %j", (raw, err) => {
    expect(() => validateCondition(raw, "c")).toThrow(err);
  });
  it("caps a group at 10 conditions", () => {
    const conditions = Array.from({ length: 11 }, () => ({ category: "tag", operator: "exists" }));
    expect(() => validateGroup({ match: "all", conditions }, "g")).toThrow(/at most 10/);
    expect(() => validateGroup({ match: "both", conditions: [] }, "g")).toThrow(/match/);
  });
});
