import { ImportRunnerService } from "./import-runner.service";
import { FakePrisma, makeRunner, seedJob } from "./imports-test-fakes";

/**
 * respond.io parity: imported lifecycle values map to workspace stages,
 * write history with actor "import" and never start automation.
 */
describe("ImportRunnerService — lifecycle stages", () => {
  const withLifecycle = (prisma: FakePrisma, csv: string) => {
    const made = makeRunner(prisma, csv);
    const lifecycle = {
      resolveMany: jest.fn(async (_ws: string, raws: string[]) => {
        const map: Record<string, string> = { customer: "customer", "hot lead": "hot_lead", lead: "lead" };
        return new Map(raws.map((r) => [r, map[r.toLowerCase()] ?? null]));
      }),
      defaultStageKey: jest.fn().mockResolvedValue("lead"),
      recordBulkChanges: jest.fn().mockResolvedValue(1),
    };
    const runner = new ImportRunnerService(
      prisma as never,
      made.media as never,
      made.tags as never,
      made.bulk as never,
      made.outbound as never,
      made.notifications as never,
      lifecycle as never,
    );
    return { ...made, runner, lifecycle };
  };

  it("maps names to stage keys, falls back to the default stage and records import history", async () => {
    const prisma = new FakePrisma();
    seedJob(prisma, { mapping: { Name: "name", Phone: "phone", Stage: "lifecycle", Tags: "tags" } });
    const { runner, lifecycle, tags } = withLifecycle(
      prisma,
      "Name,Phone,Stage,Tags\nA,0501000001,Hot Lead,vip\nB,0501000002,Unknown,\nC,0501000003,,",
    );
    await runner.run("job-seed");
    const byName = Object.fromEntries([...prisma.contacts.values()].map((c) => [c.name, c.lifecycle]));
    expect(byName).toEqual({ A: "hot_lead", B: "lead", C: "lead" });
    const [ws, entries, actor] = lifecycle.recordBulkChanges.mock.calls[0];
    expect(ws).toBe("ws1");
    expect(actor).toEqual({ type: "import" });
    expect(entries.map((e: { to: string }) => e.to).sort()).toEqual(["hot_lead", "lead", "lead"]);
    // Imports never trigger automation.
    for (const call of tags.assign.mock.calls) expect(call[2]).toEqual({ emitTriggers: false });
  });

  it("updates an existing contact's stage only when the mapped stage differs", async () => {
    const prisma = new FakePrisma();
    prisma.contacts.set("c1", { id: "c1", workspaceId: "ws1", name: "Old", phone: "+971501000001", email: null, tags: "[]", lifecycle: "lead" });
    prisma.contacts.set("c2", { id: "c2", workspaceId: "ws1", name: "Two", phone: "+971501000002", email: null, tags: "[]", lifecycle: "customer" });
    seedJob(prisma, {
      mapping: { Name: "name", Phone: "phone", Stage: "lifecycle" },
      options: { matchBy: "phone", updateExisting: true },
    });
    const { runner, lifecycle } = withLifecycle(prisma, "Name,Phone,Stage\nOld,0501000001,Customer\nTwo,0501000002,customer");
    await runner.run("job-seed");
    expect(prisma.contacts.get("c1")?.lifecycle).toBe("customer");
    expect(prisma.contacts.get("c2")?.lifecycle).toBe("customer");
    expect(lifecycle.recordBulkChanges.mock.calls[0][1]).toEqual([{ contactId: "c1", from: "lead", to: "customer" }]);
  });
});
