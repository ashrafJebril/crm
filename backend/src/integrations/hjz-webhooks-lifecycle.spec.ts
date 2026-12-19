import { HjzWebhooksService } from "./hjz-webhooks.service";
import { TiremallWebhooksService } from "./tiremall-webhooks.service";

/** respond.io parity: sync-driven lifecycle changes go through the stage service (actor "system"). */
describe("integration sync — lifecycle through LifecycleStagesService", () => {
  const client = { id: "hjz-c1", tenantId: "tenant-1", name: "Lina", phone: "+962790000000", tags: [] };
  let prisma: any;
  let lifecycle: { setContactLifecycle: jest.Mock };

  beforeEach(() => {
    prisma = {
      workspace: { upsert: jest.fn().mockResolvedValue({ id: "ws-1" }), findUnique: jest.fn().mockResolvedValue(null) },
      contact: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    lifecycle = { setContactLifecycle: jest.fn().mockResolvedValue({ changed: true }) };
  });

  it("HJZ churn routes through setContactLifecycle with createMissing", async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({ id: "ct-1", externalSource: "hjz" });
    const svc = new HjzWebhooksService(prisma, undefined, lifecycle as never);
    await svc.handle({ event: "client.deleted", client });
    expect(lifecycle.setContactLifecycle).toHaveBeenCalledWith("ws-1", "ct-1", "churned", { type: "system" }, { createMissing: true });
    expect(prisma.contact.update).not.toHaveBeenCalled();
  });

  it("HJZ upsert of an hjz contact writes the rest directly and the lifecycle via the service", async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({ id: "ct-1", externalSource: "hjz" });
    const svc = new HjzWebhooksService(prisma, undefined, lifecycle as never);
    await svc.handle({ event: "client.upserted", client: { ...client, blocked: true } });
    expect(prisma.contact.update.mock.calls[0][0].data.lifecycle).toBeUndefined();
    expect(lifecycle.setContactLifecycle).toHaveBeenCalledWith("ws-1", "ct-1", "blocked", { type: "system" }, { createMissing: true });
  });

  it("a blocked HJZ client carries over to a CRM-born contact through the service", async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({ id: "ct-9", externalSource: "whatsapp" });
    const svc = new HjzWebhooksService(prisma, undefined, lifecycle as never);
    await svc.handle({ event: "client.upserted", client: { ...client, blocked: true } });
    expect(prisma.contact.update.mock.calls[0][0].data.lifecycle).toBeUndefined();
    expect(lifecycle.setContactLifecycle).toHaveBeenCalledWith("ws-1", "ct-9", "blocked", { type: "system" }, { createMissing: true });
  });

  it("Tiremall customer.deleted churns through the service", async () => {
    prisma.workspace.upsert.mockResolvedValue({ id: "ws-t" });
    prisma.contact.findUnique.mockResolvedValue({ id: "ct-t" });
    const svc = new TiremallWebhooksService(prisma, lifecycle as never);
    await svc.handle({ event: "customer.deleted", customers: [{ id: "x1", name: "N" }] } as never);
    expect(lifecycle.setContactLifecycle).toHaveBeenCalledWith("ws-t", "ct-t", "churned", { type: "system" }, { createMissing: true });
  });
});
