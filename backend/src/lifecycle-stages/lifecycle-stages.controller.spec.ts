import "reflect-metadata";
import { ROUTE_PERMISSIONS, routesOf } from "../permissions/permission-map";
import { LIFECYCLE_SERVICE } from "../parity/parity-contracts";
import { MODULE_METADATA } from "@nestjs/common/constants";
import { ContactLifecycleController, LifecycleStagesController } from "./lifecycle-stages.controller";
import { LifecycleStagesModule } from "./lifecycle-stages.module";
import { LifecycleStagesService } from "./lifecycle-stages.service";

describe("lifecycle stage controllers", () => {
  const svc = {
    list: jest.fn().mockResolvedValue([]),
    create: jest.fn().mockResolvedValue({ id: "s1" }),
    reorder: jest.fn().mockResolvedValue([]),
    update: jest.fn().mockResolvedValue({ id: "s1" }),
    archive: jest.fn().mockResolvedValue({ id: "s1" }),
    setContactLifecycle: jest.fn().mockResolvedValue({ changed: true, from: "lead", to: "customer" }),
    history: jest.fn().mockResolvedValue([]),
    block: jest.fn().mockResolvedValue({ blocked: true }),
    unblock: jest.fn().mockResolvedValue({ blocked: false }),
  };
  const stages = new LifecycleStagesController(svc as never);
  const contacts = new ContactLifecycleController(svc as never);
  const user = { type: "user" as const, id: "u1" };

  beforeEach(() => jest.clearAllMocks());

  it("stage routes delegate to the service", async () => {
    await stages.list("ws1", "1");
    expect(svc.list).toHaveBeenCalledWith("ws1", { includeArchived: true });
    await stages.list("ws1");
    expect(svc.list).toHaveBeenLastCalledWith("ws1", { includeArchived: false });
    await stages.create("ws1", { name: "Paid" });
    expect(svc.create).toHaveBeenCalledWith("ws1", { name: "Paid" });
    await stages.reorder("ws1", { keys: ["a", "b"] });
    expect(svc.reorder).toHaveBeenCalledWith("ws1", ["a", "b"]);
    await stages.update("ws1", "s1", { isDefault: true });
    expect(svc.update).toHaveBeenCalledWith("ws1", "s1", { isDefault: true });
    await stages.archive("ws1", "s1");
    expect(svc.archive).toHaveBeenCalledWith("ws1", "s1");
  });

  it("POST /contacts/:id/lifecycle sets the stage with the requester as actor", async () => {
    const res = await contacts.setLifecycle("ws1", user, "c1", { key: "customer", conversationId: "conv1" });
    expect(svc.setContactLifecycle).toHaveBeenCalledWith("ws1", "c1", "customer", user, { conversationId: "conv1" });
    expect(res).toEqual({ ok: true, changed: true, from: "lead", to: "customer" });
    await contacts.setLifecycle("ws1", user, "c1", { key: null });
    expect(svc.setContactLifecycle).toHaveBeenLastCalledWith("ws1", "c1", null, user, { conversationId: null });
  });

  it("history, block and unblock delegate", async () => {
    await contacts.history("ws1", "c1", "20");
    expect(svc.history).toHaveBeenCalledWith("ws1", "c1", { limit: 20 });
    await contacts.block("ws1", user, "c1");
    expect(svc.block).toHaveBeenCalledWith("ws1", "c1", user);
    await contacts.unblock("ws1", user, "c1");
    expect(svc.unblock).toHaveBeenCalledWith("ws1", "c1", user);
  });

  it("every route is in the permission map with the right permission", () => {
    const keys = [...routesOf(LifecycleStagesController), ...routesOf(ContactLifecycleController)].map((r) => r.key);
    expect(keys.sort()).toEqual(
      [
        "GET /lifecycle-stages",
        "POST /lifecycle-stages",
        "PUT /lifecycle-stages/order",
        "PATCH /lifecycle-stages/:id",
        "DELETE /lifecycle-stages/:id",
        "POST /contacts/:id/lifecycle",
        "GET /contacts/:id/lifecycle-history",
        "POST /contacts/:id/block",
        "POST /contacts/:id/unblock",
      ].sort(),
    );
    expect(ROUTE_PERMISSIONS["GET /lifecycle-stages"]).toBe("contacts.view");
    for (const k of ["POST /lifecycle-stages", "PUT /lifecycle-stages/order", "PATCH /lifecycle-stages/:id", "DELETE /lifecycle-stages/:id"]) {
      expect(ROUTE_PERMISSIONS[k]).toBe("settings.manage");
    }
    for (const k of ["POST /contacts/:id/lifecycle", "POST /contacts/:id/block", "POST /contacts/:id/unblock"]) {
      expect(ROUTE_PERMISSIONS[k]).toBe("contacts.update");
    }
    expect(ROUTE_PERMISSIONS["GET /contacts/:id/lifecycle-history"]).toBe("contacts.view");
  });

  it("the module provides the LIFECYCLE_SERVICE contract token from the service", () => {
    const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, LifecycleStagesModule) as unknown[];
    expect(providers).toContainEqual({ provide: LIFECYCLE_SERVICE, useExisting: LifecycleStagesService });
    const exportsList = Reflect.getMetadata(MODULE_METADATA.EXPORTS, LifecycleStagesModule) as unknown[];
    expect(exportsList).toEqual(expect.arrayContaining([LifecycleStagesService, LIFECYCLE_SERVICE]));
  });
});
