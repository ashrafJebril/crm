import { HttpException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { LJoteckClient } from "../integrations/l-joteck.client";
import { PermissionService } from "../permissions/permission.service";
import type { Viewer } from "../permissions/visibility";
import type { CreateFlagDto, TrainFlagDto, UpdateCorrectionDto } from "./training.dto";

/** l's FlagResponse / CorrectionResponse, passed through as-is (snake_case). */
export interface LCorrection {
  id: string;
  flag_id: string;
  rule: string;
  correct_reply: string;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}
export interface LFlag {
  id: string;
  agent_id: string;
  message_id: string | null;
  trace_id: string | null;
  customer_message: string;
  ai_reply: string;
  reason: string | null;
  flagged_by_id: string;
  flagged_by_name: string;
  status: "open" | "trained" | "dismissed" | "promoted";
  created_at: string;
  correction: LCorrection | null;
}

const PASS = "training.";
/** l drafts the rule with an LLM on train (up to ~20 s); the client has no default timeout. */
const TRAIN_TIMEOUT_MS = 45_000;
const CALL_TIMEOUT_MS = 15_000;

function err(status: number, key: string): HttpException {
  return new HttpException({ statusCode: status, message: key }, status);
}

@Injectable()
export class TrainingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly client: LJoteckClient,
    private readonly perms: PermissionService,
  ) {}

  private async lWorkspaceId(workspaceId: string): Promise<string | null> {
    const ws = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { lWorkspaceId: true },
    });
    return ws?.lWorkspaceId ?? null;
  }

  private async requireLinked(workspaceId: string): Promise<string> {
    const lid = await this.lWorkspaceId(workspaceId);
    if (!lid) throw err(409, "training.agent_off");
    return lid;
  }

  async flag(workspaceId: string, viewer: Viewer, dto: CreateFlagDto): Promise<LFlag> {
    const lid = await this.requireLinked(workspaceId);
    const userId = viewer.userId;
    // Only messages in conversations this member may see (assigned-only roles).
    const scope = await this.perms.conversationScope(workspaceId, viewer);
    const msg = await this.prisma.message.findFirst({
      where: { id: dto.messageId, workspaceId, conversation: scope },
      select: { id: true, from: true, lMessageId: true },
    });
    if (!msg) throw err(404, "training.message_not_found");
    if (msg.from !== "ai" || !msg.lMessageId) throw err(422, "training.not_flaggable");
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    return this.client.request<LFlag>(`/workspaces/${lid}/flags`, {
      method: "POST",
      body: {
        message_id: msg.lMessageId,
        reason: dto.reason,
        flagged_by_id: userId,
        flagged_by_name: user?.name?.trim() || "Team member",
      },
      passErrors: PASS,
      timeoutMs: CALL_TIMEOUT_MS,
    });
  }

  async list(workspaceId: string, viewer: Viewer, status?: string): Promise<{ connected: boolean; flags: LFlag[] }> {
    const lid = await this.lWorkspaceId(workspaceId);
    if (!lid) return { connected: false, flags: [] };
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    let flags = await this.client.request<LFlag[]>(`/workspaces/${lid}/flags${qs}`, {
      passErrors: PASS,
      timeoutMs: CALL_TIMEOUT_MS,
    });
    // Flags carry customer text: a restricted viewer only sees flags on messages in conversations they may see.
    const scope = await this.perms.conversationScope(workspaceId, viewer);
    if (Object.keys(scope).length > 0) {
      const ids = flags.map((f) => f.message_id).filter((m): m is string => !!m);
      const rows = ids.length
        ? await this.prisma.message.findMany({
            where: { workspaceId, lMessageId: { in: ids }, conversation: scope },
            select: { lMessageId: true },
          })
        : [];
      const visible = new Set(rows.map((r) => r.lMessageId));
      flags = flags.filter((f) => f.message_id !== null && visible.has(f.message_id));
    }
    return { connected: true, flags };
  }

  async train(workspaceId: string, flagId: string, dto: TrainFlagDto): Promise<LFlag> {
    const lid = await this.requireLinked(workspaceId);
    return this.client.request<LFlag>(`/workspaces/${lid}/flags/${encodeURIComponent(flagId)}/train`, {
      method: "POST",
      body: { correct_reply: dto.correctReply },
      passErrors: PASS,
      timeoutMs: TRAIN_TIMEOUT_MS,
    });
  }

  async dismiss(workspaceId: string, flagId: string): Promise<LFlag> {
    const lid = await this.requireLinked(workspaceId);
    return this.client.request<LFlag>(`/workspaces/${lid}/flags/${encodeURIComponent(flagId)}/dismiss`, {
      method: "POST",
      passErrors: PASS,
      timeoutMs: CALL_TIMEOUT_MS,
    });
  }

  async updateCorrection(workspaceId: string, id: string, dto: UpdateCorrectionDto): Promise<LCorrection> {
    const lid = await this.requireLinked(workspaceId);
    const body: Record<string, unknown> = {};
    if (dto.rule !== undefined) body.rule = dto.rule;
    if (dto.correctReply !== undefined) body.correct_reply = dto.correctReply;
    if (dto.enabled !== undefined) body.enabled = dto.enabled;
    return this.client.request<LCorrection>(`/workspaces/${lid}/corrections/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body,
      passErrors: PASS,
      timeoutMs: CALL_TIMEOUT_MS,
    });
  }
}
