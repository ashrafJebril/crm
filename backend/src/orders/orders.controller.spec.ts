import { CapiController } from "./capi.controller";
import { ContactOrdersController, OrdersController } from "./orders.controller";

describe("orders / CAPI controllers delegate with the workspace and actor", () => {
  it("OrdersController + ContactOrdersController", async () => {
    const svc = {
      create: jest.fn(async () => ({ id: "o1" })),
      list: jest.fn(async () => ({ items: [] })),
      update: jest.fn(async () => ({ id: "o1" })),
      listForContact: jest.fn(async () => ({ items: [] })),
    };
    const c = new OrdersController(svc as never);
    await c.create("ws1", "u1", { contactId: "k1", value: 5 });
    expect(svc.create).toHaveBeenCalledWith("ws1", { contactId: "k1", value: 5 }, { type: "user", id: "u1" });
    await c.list("ws1", "2026-11-01", "2026-11-30", "k1", "A", "paid", "2", "10");
    expect(svc.list).toHaveBeenCalledWith("ws1", { from: "2026-11-01", to: "2026-11-30", contactId: "k1", adSourceId: "A", status: "paid", page: "2", pageSize: "10" });
    await c.update("ws1", "o1", { status: "refunded" });
    expect(svc.update).toHaveBeenCalledWith("ws1", "o1", { status: "refunded" });
    await new ContactOrdersController(svc as never).list("ws1", "k1");
    expect(svc.listForContact).toHaveBeenCalledWith("ws1", "k1");
  });

  it("CapiController", async () => {
    const svc = {
      settingsDto: jest.fn(async () => ({})),
      updateSettings: jest.fn(async () => ({})),
      sendTest: jest.fn(async () => ({})),
      listEvents: jest.fn(async () => ({})),
      retry: jest.fn(async () => ({})),
    };
    const c = new CapiController(svc as never);
    await c.getSettings("ws1");
    expect(svc.settingsDto).toHaveBeenCalledWith("ws1");
    await c.putSettings("ws1", { enabled: true });
    expect(svc.updateSettings).toHaveBeenCalledWith("ws1", { enabled: true });
    await c.test("ws1", undefined as never);
    expect(svc.sendTest).toHaveBeenCalledWith("ws1", {});
    await c.events("ws1", "failed", "1", undefined);
    expect(svc.listEvents).toHaveBeenCalledWith("ws1", { status: "failed", page: "1", pageSize: undefined });
    await c.retry("ws1", "e1");
    expect(svc.retry).toHaveBeenCalledWith("ws1", "e1");
  });
});

describe("permission map covers every orders / CAPI route", () => {
  it("has an entry for each route with the chosen permission", () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { ROUTE_PERMISSIONS, routesOf } = require("../permissions/permission-map");
    const keys = [OrdersController, ContactOrdersController, CapiController].flatMap((c) => routesOf(c).map((r: { key: string }) => r.key));
    expect(keys.sort()).toEqual(
      [
        "POST /orders",
        "GET /orders",
        "PATCH /orders/:id",
        "GET /contacts/:id/orders",
        "GET /settings/capi",
        "PUT /settings/capi",
        "POST /settings/capi/test",
        "GET /capi/events",
        "POST /capi/events/:id/retry",
      ].sort(),
    );
    expect(Object.fromEntries(keys.map((k) => [k, ROUTE_PERMISSIONS[k]]))).toEqual({
      "POST /orders": "contacts.update",
      "GET /orders": "contacts.view",
      "PATCH /orders/:id": "contacts.update",
      "GET /contacts/:id/orders": "contacts.view",
      "GET /settings/capi": "connectors.view",
      "PUT /settings/capi": "connectors.manage",
      "POST /settings/capi/test": "connectors.manage",
      "GET /capi/events": "connectors.view",
      "POST /capi/events/:id/retry": "connectors.manage",
    });
  });
});
