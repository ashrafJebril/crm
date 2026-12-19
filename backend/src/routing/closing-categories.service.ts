import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { LIFECYCLE_SERVICE, type LifecycleServiceContract } from "../parity/parity-contracts";
import { PrismaService } from "../prisma/prisma.service";
import {
  AUTO_CLOSE_MAX_MINUTES,
  AUTO_CLOSE_MIN_MINUTES,
  CATEGORY_OUTCOMES,
  CLOSING_NOTE_MODES,
  type ClosingNoteMode,
} from "./routing-constants";

export interface CategoryInput {
  name?: string;
  description?: string | null;
  outcome?: string;
  lostStageKey?: string | null;
  position?: number;
  /** PATCH only: false restores an archived category. */
  archived?: boolean;
}

const CATEGORY_SELECT = {
  id: true,
  name: true,
  description: true,
  outcome: true,
  lostStageKey: true,
  position: true,
  archivedAt: true,
} satisfies Prisma.ClosingCategorySelect;

function isP2002(e: unknown): boolean {
  return (e as { code?: string })?.code === "P2002";
}

/**
 * respond.io parity: closing categories ("Converted", "Not interested"…) and
 * the conversation settings (auto-close window, closing-note mode).
 */
@Injectable()
export class ClosingCategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(LIFECYCLE_SERVICE) private readonly lifecycle?: LifecycleServiceContract,
  ) {}

  // ── settings ──────────────────────────────────────────────────────────

  async getSettings(workspaceId: string) {
    const ws = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { autoCloseMinutes: true, closingNoteMode: true },
    });
    if (!ws) throw new NotFoundException("Workspace not found");
    return { autoCloseMinutes: ws.autoCloseMinutes ?? null, closingNoteMode: (ws.closingNoteMode || "off") as ClosingNoteMode };
  }

  async updateSettings(workspaceId: string, dto: { autoCloseMinutes?: number | null; closingNoteMode?: string }) {
    const data: Prisma.WorkspaceUpdateInput = {};
    if (dto.autoCloseMinutes !== undefined) {
      const v = dto.autoCloseMinutes;
      if (v !== null) {
        if (!Number.isInteger(v) || v < AUTO_CLOSE_MIN_MINUTES || v > AUTO_CLOSE_MAX_MINUTES) {
          throw new BadRequestException({
            message: `autoCloseMinutes must be null or an integer between ${AUTO_CLOSE_MIN_MINUTES} and ${AUTO_CLOSE_MAX_MINUTES}`,
            code: "settings.auto_close_range",
          });
        }
      }
      data.autoCloseMinutes = v;
    }
    if (dto.closingNoteMode !== undefined) {
      if (!(CLOSING_NOTE_MODES as readonly string[]).includes(dto.closingNoteMode)) {
        throw new BadRequestException({ message: `closingNoteMode must be one of ${CLOSING_NOTE_MODES.join(", ")}`, code: "settings.closing_mode" });
      }
      data.closingNoteMode = dto.closingNoteMode;
    }
    if (Object.keys(data).length > 0) {
      await this.prisma.workspace.update({ where: { id: workspaceId }, data });
    }
    return this.getSettings(workspaceId);
  }

  // ── categories ────────────────────────────────────────────────────────

  list(workspaceId: string, opts: { includeArchived?: boolean } = {}) {
    return this.prisma.closingCategory.findMany({
      where: { workspaceId, ...(opts.includeArchived ? {} : { archivedAt: null }) },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      select: CATEGORY_SELECT,
    });
  }

  private async validateStageKey(workspaceId: string, key: string | null | undefined): Promise<string | null | undefined> {
    if (key === undefined) return undefined;
    const k = key?.trim() || null;
    if (!k || !this.lifecycle) return k;
    const stages = await this.lifecycle.listStages(workspaceId);
    if (!stages.some((s) => s.key === k)) {
      throw new BadRequestException({ message: `Unknown lifecycle stage: ${k}`, code: "closing.stage_unknown" });
    }
    return k;
  }

  private validateOutcome(outcome: string | undefined) {
    if (outcome !== undefined && !(CATEGORY_OUTCOMES as readonly string[]).includes(outcome)) {
      throw new BadRequestException({ message: `outcome must be one of ${CATEGORY_OUTCOMES.join(", ")}`, code: "closing.outcome" });
    }
  }

  async create(workspaceId: string, dto: CategoryInput) {
    const name = dto.name?.trim();
    if (!name) throw new BadRequestException({ message: "name is required", code: "closing.name_required" });
    this.validateOutcome(dto.outcome);
    const lostStageKey = await this.validateStageKey(workspaceId, dto.lostStageKey);
    const last = await this.prisma.closingCategory.findFirst({
      where: { workspaceId },
      orderBy: { position: "desc" },
      select: { position: true },
    });
    try {
      return await this.prisma.closingCategory.create({
        data: {
          workspaceId,
          name,
          description: dto.description?.trim() || null,
          outcome: dto.outcome ?? "neutral",
          lostStageKey: lostStageKey ?? null,
          position: dto.position ?? (last ? last.position + 1 : 0),
        },
        select: CATEGORY_SELECT,
      });
    } catch (e) {
      if (isP2002(e)) throw new ConflictException({ message: "A closing category with this name exists", code: "closing.name_taken" });
      throw e;
    }
  }

  async update(workspaceId: string, id: string, dto: CategoryInput) {
    const row = await this.prisma.closingCategory.findFirst({ where: { id, workspaceId }, select: { id: true } });
    if (!row) throw new NotFoundException("Closing category not found");
    const data: Prisma.ClosingCategoryUpdateInput = {};
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw new BadRequestException({ message: "name is required", code: "closing.name_required" });
      data.name = name;
    }
    if (dto.description !== undefined) data.description = dto.description?.trim() || null;
    if (dto.outcome !== undefined) {
      this.validateOutcome(dto.outcome);
      data.outcome = dto.outcome;
    }
    const lost = await this.validateStageKey(workspaceId, dto.lostStageKey);
    if (lost !== undefined) data.lostStageKey = lost;
    if (dto.position !== undefined) data.position = dto.position;
    if (dto.archived === false) data.archivedAt = null;
    if (dto.archived === true) {
      await this.assertAnotherActive(workspaceId, id);
      data.archivedAt = new Date();
    }
    try {
      return await this.prisma.closingCategory.update({ where: { id }, data, select: CATEGORY_SELECT });
    } catch (e) {
      if (isP2002(e)) throw new ConflictException({ message: "A closing category with this name exists", code: "closing.name_taken" });
      throw e;
    }
  }

  private async assertAnotherActive(workspaceId: string, id: string) {
    const others = await this.prisma.closingCategory.count({ where: { workspaceId, archivedAt: null, id: { not: id } } });
    if (others === 0) {
      throw new BadRequestException({ message: "Keep at least one active closing category", code: "closing.last_active" });
    }
  }

  /** DELETE archives (closed conversations keep their category). */
  async archive(workspaceId: string, id: string) {
    const row = await this.prisma.closingCategory.findFirst({ where: { id, workspaceId }, select: { id: true, archivedAt: true } });
    if (!row) throw new NotFoundException("Closing category not found");
    if (row.archivedAt) return { ok: true as const };
    await this.assertAnotherActive(workspaceId, id);
    await this.prisma.closingCategory.update({ where: { id }, data: { archivedAt: new Date() } });
    return { ok: true as const };
  }
}
