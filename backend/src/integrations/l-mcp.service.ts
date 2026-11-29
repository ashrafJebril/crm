import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { LAgentResolverService } from "./l-agent-resolver.service";
import { LJoteckClient } from "./l-joteck.client";
import type { LToolCall } from "./l-tools.service";

export interface LMcpServer {
  id: string;
  name: string;
  description: string;
  url: string;
  enabled: boolean;
  last_checked_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface LMcpTestResult {
  ok: boolean;
  tools: string[];
  error: string | null;
}

export interface CreateLMcpServerInput {
  name: string;
  description: string;
  url: string;
  headers?: Record<string, string>;
}

@Injectable()
export class LMcpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly client: LJoteckClient,
    private readonly resolver: LAgentResolverService,
  ) {}

  private async requireLWorkspaceId(workspaceId: string): Promise<string | null> {
    const ws = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { lWorkspaceId: true },
    });
    return ws?.lWorkspaceId ?? null;
  }

  async list(
    workspaceId: string,
  ): Promise<{ connected: boolean; servers: (LMcpServer & { bound: boolean })[] }> {
    const lWorkspaceId = await this.requireLWorkspaceId(workspaceId);
    if (!lWorkspaceId) return { connected: false, servers: [] };
    // Read the binding back from l so the toggle survives a reload.
    const slug = await this.resolver.resolveSlug(workspaceId, lWorkspaceId);
    const [servers, boundServers] = await Promise.all([
      this.client.request<LMcpServer[]>(`/workspaces/${lWorkspaceId}/mcp-servers`),
      this.client.request<LMcpServer[]>(`/workspaces/${lWorkspaceId}/agents/${slug}/mcp-servers`),
    ]);
    const boundIds = new Set(boundServers.map((s) => s.id));
    return { connected: true, servers: servers.map((s) => ({ ...s, bound: boundIds.has(s.id) })) };
  }

  /** Calls to any of the server's tools (last 30 days, newest first), from l. */
  async calls(workspaceId: string, serverId: string): Promise<LToolCall[]> {
    const lWorkspaceId = await this.requireLWorkspaceId(workspaceId);
    if (!lWorkspaceId) return [];
    return this.client.request<LToolCall[]>(
      `/workspaces/${lWorkspaceId}/mcp-servers/${encodeURIComponent(serverId)}/calls`,
    );
  }

  async create(workspaceId: string, input: CreateLMcpServerInput): Promise<LMcpServer> {
    const lWorkspaceId = await this.requireLWorkspaceId(workspaceId);
    if (!lWorkspaceId) throw new ServiceUnavailableException("Workspace is not connected to Kewy");
    return this.client.request<LMcpServer>(`/workspaces/${lWorkspaceId}/mcp-servers`, {
      method: "POST",
      body: input,
    });
  }

  async remove(workspaceId: string, serverId: string): Promise<void> {
    const lWorkspaceId = await this.requireLWorkspaceId(workspaceId);
    if (!lWorkspaceId) throw new ServiceUnavailableException("Workspace is not connected to Kewy");
    await this.client.request<void>(
      `/workspaces/${lWorkspaceId}/mcp-servers/${encodeURIComponent(serverId)}`,
      { method: "DELETE" },
    );
  }

  async bind(workspaceId: string, serverId: string): Promise<void> {
    const lWorkspaceId = await this.requireLWorkspaceId(workspaceId);
    if (!lWorkspaceId) throw new ServiceUnavailableException("Workspace is not connected to Kewy");
    const slug = await this.resolver.resolveSlug(workspaceId, lWorkspaceId);
    await this.client.request<void>(
      `/workspaces/${lWorkspaceId}/agents/${slug}/mcp-servers/${encodeURIComponent(serverId)}`,
      { method: "PUT" },
    );
  }

  async unbind(workspaceId: string, serverId: string): Promise<void> {
    const lWorkspaceId = await this.requireLWorkspaceId(workspaceId);
    if (!lWorkspaceId) throw new ServiceUnavailableException("Workspace is not connected to Kewy");
    const slug = await this.resolver.resolveSlug(workspaceId, lWorkspaceId);
    await this.client.request<void>(
      `/workspaces/${lWorkspaceId}/agents/${slug}/mcp-servers/${encodeURIComponent(serverId)}`,
      { method: "DELETE" },
    );
  }

  async test(workspaceId: string, serverId: string): Promise<LMcpTestResult> {
    const lWorkspaceId = await this.requireLWorkspaceId(workspaceId);
    if (!lWorkspaceId) throw new ServiceUnavailableException("Workspace is not connected to Kewy");
    return this.client.request<LMcpTestResult>(
      `/workspaces/${lWorkspaceId}/mcp-servers/${encodeURIComponent(serverId)}/test`,
      { method: "POST" },
    );
  }
}
