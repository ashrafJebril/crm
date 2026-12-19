import { parityListWhere, statusTransition } from "./conversation-list-filter";

describe("parityListWhere", () => {
  const now = new Date("2026-12-19T10:00:00Z");
  it("is empty without parity filters", () => {
    expect(parityListWhere({ channelIds: ["a"] }, "u1", now)).toEqual([]);
  });
  it("team, collaborator=me, snoozed only/exclude", () => {
    expect(parityListWhere({ teamId: " t1 ", collaborator: "me", snoozed: "only" }, "u1", now)).toEqual([
      { teamId: "t1" },
      { collaborators: { some: { userId: "u1" } } },
      { snoozedUntil: { gt: now } },
    ]);
    expect(parityListWhere({ snoozed: "exclude" }, "u1", now)).toEqual([{ OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }] }]);
  });
  it("ignores unknown values and collaborator=me without a viewer", () => {
    expect(parityListWhere({ collaborator: "someone", snoozed: "maybe", teamId: "" }, "u1", now)).toEqual([]);
    expect(parityListWhere({ collaborator: "me" }, null, now)).toEqual([]);
  });
});

describe("statusTransition", () => {
  it.each([
    [{ status: "human" }, "closed", "close"],
    [{ status: "pending_customer" }, "resolved", "close"],
    [{ status: "resolved" }, "closed", "close"],
    [{ status: "closed" }, "human", "open"],
    [{ status: "resolved" }, "pending_customer", "open"],
    [{ status: "human", closedAt: new Date() }, "pending_customer", "open"],
    [{ status: "human" }, "pending_customer", null],
    [{ status: "human" }, "spam", null],
    [{ status: "spam" }, "human", null],
    [{ status: "closed" }, "closed", null],
    [{ status: "closed" }, undefined, null],
  ])("%j → %s is %s", (row, next, out) => {
    expect(statusTransition(row as never, next as never)).toBe(out);
  });
});
