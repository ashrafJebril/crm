import { BadRequestException } from "@nestjs/common";
import { ContactsBulkService, LIFECYCLE_BULK_CAP } from "./contacts-bulk.service";

describe("ContactsBulkService — setLifecycle", () => {
  const build = () => {
    const prisma: any = {
      contact: {
        findMany: jest.fn(({ where }: any) => Promise.resolve((where.id.in as string[]).map((id) => ({ id })))),
      },
    };
    const lifecycle = {
      resolveStageKey: jest.fn().mockResolvedValue("customer"),
      setContactLifecycle: jest.fn(async (_w, id) => ({ changed: id !== "b", from: "lead", to: "customer" })),
    };
    const svc = new ContactsBulkService(prisma, {} as never, {} as never, {} as never, {} as never, lifecycle as never);
    return { svc, lifecycle };
  };

  it("routes each contact through setContactLifecycle with the actor", async () => {
    const { svc, lifecycle } = build();
    const res = await svc.run("ws1", { ids: ["a", "b"], op: "setLifecycle", lifecycle: "Customer" }, { actor: { type: "user", id: "u1" } });
    expect(res).toEqual({ affected: 1, skipped: 1 });
    expect(lifecycle.setContactLifecycle).toHaveBeenCalledWith("ws1", "a", "customer", { type: "user", id: "u1" }, { emitTrigger: true });
  });

  it("requires lifecycle and caps the selection", async () => {
    const { svc } = build();
    await expect(svc.run("ws1", { ids: ["a"], op: "setLifecycle" })).rejects.toBeInstanceOf(BadRequestException);
    const ids = Array.from({ length: LIFECYCLE_BULK_CAP + 1 }, (_, i) => `c${i}`);
    await expect(svc.run("ws1", { ids, op: "setLifecycle", lifecycle: "lead" })).rejects.toBeInstanceOf(BadRequestException);
  });
});
