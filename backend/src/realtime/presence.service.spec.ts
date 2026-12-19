import { AWAY_AFTER_MS, OFFLINE_AFTER_MS, PRESENCE_UPDATED, PresenceService } from "./presence.service";
import { RealtimeGateway, tracksPresence } from "./realtime.gateway";

function build() {
  const prisma = {
    user: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn().mockResolvedValue({ lastSeenAt: new Date("2026-12-19T10:00:00Z") }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    workspaceMember: {
      findMany: jest.fn().mockResolvedValue([{ workspaceId: "ws1" }, { workspaceId: "ws2" }]),
    },
  };
  const emit = jest.fn();
  const svc = new PresenceService(prisma as never);
  svc.attach(emit);
  return { prisma, emit, svc };
}

describe("PresenceService", () => {
  it("connect → online, broadcast to every workspace of the user", async () => {
    const t = build();
    await t.svc.onConnect("u1", "s1");
    expect(t.prisma.user.updateMany.mock.calls[0][0]).toEqual({
      where: { id: "u1", status: { not: "online" } },
      data: { status: "online", lastSeenAt: expect.any(Date) },
    });
    expect(t.emit).toHaveBeenCalledWith("ws1", PRESENCE_UPDATED, { userId: "u1", status: "online", lastSeenAt: "2026-12-19T10:00:00.000Z" });
    expect(t.emit).toHaveBeenCalledWith("ws2", PRESENCE_UPDATED, expect.objectContaining({ userId: "u1" }));
  });

  it("a heartbeat while already online writes lastSeenAt at most once a minute and emits nothing", async () => {
    const t = build();
    t.prisma.user.updateMany.mockResolvedValue({ count: 0 }); // status already online
    await t.svc.heartbeat("u1"); // first: lastWrite set by the status write attempt → throttled
    await t.svc.heartbeat("u1");
    expect(t.emit).not.toHaveBeenCalled();
    const seenWrites = t.prisma.user.updateMany.mock.calls.filter((c) => !("status" in c[0].data));
    expect(seenWrites.length).toBeLessThanOrEqual(1);
  });

  it("a heartbeat from away flips back to online", async () => {
    const t = build();
    await t.svc.heartbeat("u1");
    expect(t.emit).toHaveBeenCalledWith("ws1", PRESENCE_UPDATED, expect.objectContaining({ status: "online" }));
  });

  it("offline only when the last socket of the user closes", async () => {
    const t = build();
    await t.svc.onConnect("u1", "s1");
    await t.svc.onConnect("u1", "s2");
    t.emit.mockClear();
    t.prisma.user.updateMany.mockClear();
    await t.svc.onDisconnect("u1", "s1");
    expect(t.prisma.user.updateMany).not.toHaveBeenCalled();
    await t.svc.onDisconnect("u1", "s2");
    expect(t.prisma.user.updateMany).toHaveBeenCalledWith({ where: { id: "u1", status: { not: "offline" } }, data: { status: "offline" } });
    expect(t.emit).toHaveBeenCalledWith("ws1", PRESENCE_UPDATED, expect.objectContaining({ status: "offline" }));
    expect(t.svc.socketCount("u1")).toBe(0);
  });

  it("sweep: online with no heartbeat for 5 min → away; away for 30 min with no socket → offline", async () => {
    const t = build();
    const now = new Date("2026-12-19T12:00:00Z");
    t.prisma.user.findMany.mockResolvedValueOnce([{ id: "idle" }]).mockResolvedValueOnce([{ id: "gone" }, { id: "here" }]);
    await t.svc.onConnect("here", "s1");
    t.prisma.user.updateMany.mockClear();
    t.emit.mockClear();
    const res = await t.svc.sweep(now);
    expect(res).toEqual({ away: 1, offline: 1 });
    const awayCut = new Date(now.getTime() - AWAY_AFTER_MS);
    const offCut = new Date(now.getTime() - OFFLINE_AFTER_MS);
    expect(t.prisma.user.findMany.mock.calls[0][0].where).toEqual({ status: "online", OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: awayCut } }] });
    expect(t.prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: "idle", status: "online", OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: awayCut } }] },
      data: { status: "away" },
    });
    expect(t.prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: "gone", status: "away", OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: offCut } }] },
      data: { status: "offline" },
    });
    // a user with a live socket here is never swept offline
    expect(t.prisma.user.updateMany.mock.calls.some((c) => c[0].where.id === "here")).toBe(false);
  });

  it("a lost claim (another instance already moved the user) emits nothing", async () => {
    const t = build();
    t.prisma.user.findMany.mockResolvedValueOnce([{ id: "idle" }]).mockResolvedValueOnce([]);
    t.prisma.user.updateMany.mockResolvedValue({ count: 0 });
    expect(await t.svc.sweep()).toEqual({ away: 0, offline: 0 });
    expect(t.emit).not.toHaveBeenCalled();
  });

  it("lists the workspace's presence, normalising unknown statuses to offline", async () => {
    const t = build();
    t.prisma.workspaceMember.findMany.mockResolvedValue([
      { user: { id: "u1", status: "online", lastSeenAt: null } },
      { user: { id: "u2", status: "weird", lastSeenAt: new Date("2026-12-19T09:00:00Z") } },
    ]);
    expect(await t.svc.list("ws1")).toEqual([
      { userId: "u1", status: "online", lastSeenAt: null },
      { userId: "u2", status: "offline", lastSeenAt: "2026-12-19T09:00:00.000Z" },
    ]);
  });

  it("never throws on a DB error", async () => {
    const t = build();
    t.prisma.user.updateMany.mockRejectedValue(new Error("down"));
    await expect(t.svc.onConnect("u1", "s1")).resolves.toBeUndefined();
    t.prisma.user.findMany.mockRejectedValue(new Error("down"));
    await expect(t.svc.sweep()).resolves.toEqual({ away: 0, offline: 0 });
  });
});

describe("RealtimeGateway presence wiring", () => {
  const gateway = (presence: unknown) =>
    new RealtimeGateway({} as never, {} as never, {} as never, { onBump: jest.fn(() => () => {}) } as never, presence as never);

  it("a heartbeat from an agent socket reaches PresenceService", async () => {
    const presence = { heartbeat: jest.fn(), attach: jest.fn() };
    const gw = gateway(presence);
    const res = await gw.handleHeartbeat({ data: { user: { sub: "u1", workspaceId: "ws1" } } } as never);
    expect(res).toEqual({ ok: true });
    expect(presence.heartbeat).toHaveBeenCalledWith("u1");
  });

  it("support sessions and unauthenticated sockets are ignored", async () => {
    const presence = { heartbeat: jest.fn(), onDisconnect: jest.fn() };
    const gw = gateway(presence);
    expect(await gw.handleHeartbeat({ data: { user: { sub: "u1", impersonating: true } } } as never)).toEqual({ ok: false });
    expect(await gw.handleHeartbeat({ data: {} } as never)).toEqual({ ok: false });
    gw.handleDisconnect({ id: "s1", data: { user: { sub: "u1", isSuperAdmin: true } } } as never);
    expect(presence.heartbeat).not.toHaveBeenCalled();
    expect(presence.onDisconnect).not.toHaveBeenCalled();
  });

  it("disconnect of an agent socket reports to presence", () => {
    const presence = { onDisconnect: jest.fn() };
    const gw = gateway(presence);
    gw.handleDisconnect({ id: "s1", data: { user: { sub: "u1", workspaceId: "ws1" } } } as never);
    expect(presence.onDisconnect).toHaveBeenCalledWith("u1", "s1");
  });

  it("onModuleInit attaches the room emitter", () => {
    const presence = { attach: jest.fn() };
    const gw = gateway(presence);
    const to = jest.fn(() => ({ emit: jest.fn() }));
    (gw as unknown as { server: unknown }).server = { to };
    gw.onModuleInit();
    const emit = presence.attach.mock.calls[0][0];
    emit("ws1", "presence.updated", {});
    expect(to).toHaveBeenCalledWith("workspace:ws1");
    gw.onModuleDestroy();
  });

  it("tracksPresence", () => {
    expect(tracksPresence({})).toBe(true);
    expect(tracksPresence({ impersonating: true })).toBe(false);
    expect(tracksPresence({ isSuperAdmin: true })).toBe(false);
  });
});
