import { ServiceUnavailableException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { LToolsService } from "./l-tools.service";
import { LJoteckClient } from "./l-joteck.client";
import { LAgentResolverService } from "./l-agent-resolver.service";
import { PrismaService } from "../prisma/prisma.service";

const TOOL = {
  id: "tool-1", name: "weather", description: "d", method: "GET",
  url_template: "https://x/{city}", enabled: true, created_at: "2026-09-06T00:00:00Z",
  params: ["city"],
};

describe("LToolsService", () => {
  let svc: LToolsService;
  let prisma: any;
  let client: any;
  let resolver: any;

  beforeEach(async () => {
    prisma = { workspace: { findUnique: jest.fn().mockResolvedValue({ lWorkspaceId: "l-ws-1" }) } };
    client = { request: jest.fn() };
    resolver = { resolveSlug: jest.fn().mockResolvedValue("customer-support") };

    const moduleRef = await Test.createTestingModule({
      providers: [
        LToolsService,
        { provide: PrismaService, useValue: prisma },
        { provide: LJoteckClient, useValue: client },
        { provide: LAgentResolverService, useValue: resolver },
      ],
    }).compile();
    svc = moduleRef.get(LToolsService);
  });

  it("lists tools for a connected workspace, marking which are bound to the agent", async () => {
    const OTHER = { ...TOOL, id: "tool-2", name: "other" };
    client.request.mockImplementation(async (path: string) =>
      path === "/workspaces/l-ws-1/tools" ? [TOOL, OTHER] : [TOOL],
    );
    const result = await svc.list("ws-1");
    expect(result).toEqual({
      connected: true,
      tools: [{ ...TOOL, bound: true }, { ...OTHER, bound: false }],
    });
    expect(client.request).toHaveBeenCalledWith("/workspaces/l-ws-1/tools");
    expect(client.request).toHaveBeenCalledWith("/workspaces/l-ws-1/agents/customer-support/tools");
  });

  it("returns connected:false when unlinked", async () => {
    prisma.workspace.findUnique.mockResolvedValue({ lWorkspaceId: null });
    expect(await svc.list("ws-1")).toEqual({ connected: false, tools: [] });
  });

  it("updates a tool with a PATCH to l, passing null header values through", async () => {
    client.request.mockResolvedValue(TOOL);
    const input = { description: "new", headers: { "x-api-key": null, "x-new": "v" } };
    const result = await svc.updateTool("ws-1", "tool 1", input);
    expect(result).toEqual(TOOL);
    expect(client.request).toHaveBeenCalledWith("/workspaces/l-ws-1/tools/tool%201", {
      method: "PATCH",
      body: input,
    });
  });

  it("refuses to update a tool when unlinked", async () => {
    prisma.workspace.findUnique.mockResolvedValue({ lWorkspaceId: null });
    await expect(svc.updateTool("ws-1", "tool-1", {})).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it("creates a tool", async () => {
    client.request.mockResolvedValue(TOOL);
    const input = { name: "weather", description: "d", method: "GET", url_template: "https://x/{city}" };
    const result = await svc.create("ws-1", input);
    expect(result).toEqual(TOOL);
    expect(client.request).toHaveBeenCalledWith("/workspaces/l-ws-1/tools", { method: "POST", body: input });
  });

  it("deletes a tool", async () => {
    await svc.remove("ws-1", "tool-1");
    expect(client.request).toHaveBeenCalledWith("/workspaces/l-ws-1/tools/tool-1", { method: "DELETE" });
  });

  it("binds a tool to the resolved agent slug", async () => {
    await svc.bind("ws-1", "tool-1");
    expect(resolver.resolveSlug).toHaveBeenCalledWith("ws-1", "l-ws-1");
    expect(client.request).toHaveBeenCalledWith(
      "/workspaces/l-ws-1/agents/customer-support/tools/tool-1", { method: "PUT" },
    );
  });

  it("unbinds a tool from the resolved agent slug", async () => {
    await svc.unbind("ws-1", "tool-1");
    expect(client.request).toHaveBeenCalledWith(
      "/workspaces/l-ws-1/agents/customer-support/tools/tool-1", { method: "DELETE" },
    );
  });

  it("reads a tool's call log from l", async () => {
    const CALL = { id: "c1", tool_name: "weather", ok: true };
    client.request.mockResolvedValue([CALL]);
    expect(await svc.calls("ws-1", "tool-1")).toEqual([CALL]);
    expect(client.request).toHaveBeenCalledWith("/workspaces/l-ws-1/tools/tool-1/calls");
  });

  it("returns no calls for an unlinked workspace", async () => {
    prisma.workspace.findUnique.mockResolvedValue({ lWorkspaceId: null });
    expect(await svc.calls("ws-1", "tool-1")).toEqual([]);
    expect(client.request).not.toHaveBeenCalled();
  });

  it("throws when binding on an unlinked workspace", async () => {
    prisma.workspace.findUnique.mockResolvedValue({ lWorkspaceId: null });
    await expect(svc.bind("ws-1", "tool-1")).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(resolver.resolveSlug).not.toHaveBeenCalled();
  });
});
