import { Body, Controller, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { CurrentViewer, CurrentWorkspace } from "../common/current-workspace.decorator";
import type { Viewer } from "../permissions/visibility";
import { CreateFlagDto, ListFlagsQueryDto, TrainFlagDto, UpdateCorrectionDto } from "./training.dto";
import { TrainingService } from "./training.service";

@Controller("training")
export class TrainingController {
  constructor(private readonly svc: TrainingService) {}

  @Post("flags")
  flag(@CurrentWorkspace() workspaceId: string, @CurrentViewer() viewer: Viewer, @Body() dto: CreateFlagDto) {
    return this.svc.flag(workspaceId, viewer, dto);
  }

  @Get("flags")
  list(@CurrentWorkspace() workspaceId: string, @Query() q: ListFlagsQueryDto) {
    return this.svc.list(workspaceId, q.status);
  }

  @Post("flags/:id/train")
  train(@CurrentWorkspace() workspaceId: string, @Param("id") id: string, @Body() dto: TrainFlagDto) {
    return this.svc.train(workspaceId, id, dto);
  }

  @Post("flags/:id/dismiss")
  dismiss(@CurrentWorkspace() workspaceId: string, @Param("id") id: string) {
    return this.svc.dismiss(workspaceId, id);
  }

  @Patch("corrections/:id")
  updateCorrection(@CurrentWorkspace() workspaceId: string, @Param("id") id: string, @Body() dto: UpdateCorrectionDto) {
    return this.svc.updateCorrection(workspaceId, id, dto);
  }
}
