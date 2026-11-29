import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { LAgentResolverService } from "./l-agent-resolver.service";
import { LJoteckClient } from "./l-joteck.client";

export interface LTool {
  id: string;
  name: string;
  description: string;
  method: string;
  url_template: string;
  enabled: boolean;
  created_at: string;
  params: string[];
}

/** A tool as the Tools tab shows it: `bound` is whether the agent may call it. */
export interface LToolRow extends LTool {
  bound: boolean;
}

export interface CreateLToolInput {
  name: string;
  description: string;
  method: string;
  url_template: string;
  headers?: Record<string, string>;
  body_template?: Record<string, unknown> | null;
  param_descriptions?: Record<string, string>;
}

@Injectable()
export class LToolsService {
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

  async list(workspaceId: string): Promise<{ connected: boolean; tools: LToolRow[] }> {
    const lWorkspaceId = await this.requireLWorkspaceId(workspaceId);
    if (!lWorkspaceId) return { connected: false, tools: [] };
    // The binding lives in l, so read it back with the list. Without this the
    // toggle had no source of truth and showed "off" after every reload.
    const slug = await this.resolver.resolveSlug(workspaceId, lWorkspaceId);
    const [tools, boundTools] = await Promise.all([
      this.client.request<LTool[]>(`/workspaces/${lWorkspaceId}/tools`),
      this.client.request<LTool[]>(`/workspaces/${lWorkspaceId}/agents/${slug}/tools`),
    ]);
    const boundIds = new Set(boundTools.map((t) => t.id));
    return { connected: true, tools: tools.map((t) => ({ ...t, bound: boundIds.has(t.id) })) };
  }

  async create(workspaceId: string, input: CreateLToolInput): Promise<LTool> {
    const lWorkspaceId = await this.requireLWorkspaceId(workspaceId);
    if (!lWorkspaceId) throw new ServiceUnavailableException("Workspace is not connected to Kewy");
    return this.client.request<LTool>(`/workspaces/${lWorkspaceId}/tools`, { method: "POST", body: input });
  }

  async remove(workspaceId: string, toolId: string): Promise<void> {
    const lWorkspaceId = await this.requireLWorkspaceId(workspaceId);
    if (!lWorkspaceId) throw new ServiceUnavailableException("Workspace is not connected to Kewy");
    await this.client.request<void>(
      `/workspaces/${lWorkspaceId}/tools/${encodeURIComponent(toolId)}`,
      { method: "DELETE" },
    );
  }

  async bind(workspaceId: string, toolId: string): Promise<void> {
    const lWorkspaceId = await this.requireLWorkspaceId(workspaceId);
    if (!lWorkspaceId) throw new ServiceUnavailableException("Workspace is not connected to Kewy");
    const slug = await this.resolver.resolveSlug(workspaceId, lWorkspaceId);
    await this.client.request<void>(
      `/workspaces/${lWorkspaceId}/agents/${slug}/tools/${encodeURIComponent(toolId)}`,
      { method: "PUT" },
    );
  }

  async unbind(workspaceId: string, toolId: string): Promise<void> {
    const lWorkspaceId = await this.requireLWorkspaceId(workspaceId);
    if (!lWorkspaceId) throw new ServiceUnavailableException("Workspace is not connected to Kewy");
    const slug = await this.resolver.resolveSlug(workspaceId, lWorkspaceId);
    await this.client.request<void>(
      `/workspaces/${lWorkspaceId}/agents/${slug}/tools/${encodeURIComponent(toolId)}`,
      { method: "DELETE" },
    );
  }
}
