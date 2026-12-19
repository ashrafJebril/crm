import {
  DEFAULT_CLOSING_CATEGORIES,
  DEFAULT_LIFECYCLE_STAGES,
  seedParityDefaults,
  seedWorkspaceDefaults,
} from "./workspace-defaults";

describe("workspace defaults — respond.io parity", () => {
  const client = (have: { stages?: Array<{ key: string; isDefault?: boolean }>; categories?: string[] } = {}) => ({
    pipeline: { findFirst: jest.fn().mockResolvedValue({ id: "p1" }), create: jest.fn() },
    ticketStage: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() },
    lostReason: { count: jest.fn().mockResolvedValue(1), createMany: jest.fn() },
    segment: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() },
    lifecycleStage: { findMany: jest.fn().mockResolvedValue(have.stages ?? []), createMany: jest.fn() },
    closingCategory: {
      findMany: jest.fn().mockResolvedValue((have.categories ?? []).map((name) => ({ name }))),
      createMany: jest.fn(),
    },
  });

  it("seeds the four lifecycle stages (lead default, customer won, churned lost) like the migration", async () => {
    const db = client();
    await seedWorkspaceDefaults(db as never, "ws1");
    const data = db.lifecycleStage.createMany.mock.calls[0][0].data;
    expect(data.map((s: { key: string }) => s.key)).toEqual(["lead", "hot_lead", "customer", "churned"]);
    expect(data.find((s: { key: string }) => s.key === "lead")).toMatchObject({ workspaceId: "ws1", name: "New Lead", isDefault: true, kind: "active" });
    expect(data.find((s: { key: string }) => s.key === "customer")).toMatchObject({ isWon: true });
    expect(data.find((s: { key: string }) => s.key === "churned")).toMatchObject({ kind: "lost" });
    expect(data.filter((s: { isDefault: boolean }) => s.isDefault)).toHaveLength(1);
  });

  it("seeds the four closing categories with descriptions", async () => {
    const db = client();
    await seedWorkspaceDefaults(db as never, "ws1");
    const data = db.closingCategory.createMany.mock.calls[0][0].data;
    expect(data.map((c: { name: string }) => c.name)).toEqual(["Sales Inquiry", "General Inquiry", "Payment Issue", "Others"]);
    for (const c of data) expect(c.description).toBeTruthy();
    expect(DEFAULT_CLOSING_CATEGORIES).toHaveLength(4);
  });

  it("is idempotent and never adds a second default", async () => {
    const db = client({ stages: [{ key: "lead", isDefault: false }, { key: "vip", isDefault: true }], categories: ["Others"] });
    const res = await seedParityDefaults(db as never, "ws1");
    expect(res).toEqual({ lifecycleStagesCreated: 3, closingCategoriesCreated: 3 });
    const data = db.lifecycleStage.createMany.mock.calls[0][0].data;
    expect(data.some((s: { isDefault: boolean }) => s.isDefault)).toBe(false);

    const full = client({ stages: DEFAULT_LIFECYCLE_STAGES.map((s) => ({ key: s.key })), categories: DEFAULT_CLOSING_CATEGORIES.map((c) => c.name) });
    expect(await seedParityDefaults(full as never, "ws1")).toEqual({ lifecycleStagesCreated: 0, closingCategoriesCreated: 0 });
    expect(full.lifecycleStage.createMany).not.toHaveBeenCalled();
    expect(full.closingCategory.createMany).not.toHaveBeenCalled();
  });

  it("skips quietly for a client without the parity models", async () => {
    expect(await seedParityDefaults({} as never, "ws1")).toEqual({ lifecycleStagesCreated: 0, closingCategoriesCreated: 0 });
  });
});
