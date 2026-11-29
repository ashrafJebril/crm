import { Body, Controller, Get, HttpException, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { CurrentViewer, CurrentWorkspace } from "../common/current-workspace.decorator";
import type { Viewer } from "../permissions/visibility";
import { CreateFlagDto, ListFlagsQueryDto, TrainFlagDto, UpdateCorrectionDto } from "./training.dto";
import { TrainingService } from "./training.service";

const uuidPipe = (key: string) =>
  new ParseUUIDPipe({ exceptionFactory: () => new HttpException({ statusCode: 404, message: key }, 404) });
const flagId = () => uuidPipe("training.flag_not_found");
const correctionId = () => uuidPipe("training.correction_not_found");

@Controller("training")
export class TrainingController {
  constructor(private readonly svc: TrainingService) {}

  @Post("flags")
  flag(@CurrentWorkspace() workspaceId: string, @CurrentViewer() viewer: Viewer, @Body() dto: CreateFlagDto) {
    return this.svc.flag(workspaceId, viewer, dto);
  }

  @Get("flags")
  list(@CurrentWorkspace() workspaceId: string, @CurrentViewer() viewer: Viewer, @Query() q: ListFlagsQueryDto) {
    return this.svc.list(workspaceId, viewer, q.status);
  }

  @Post("flags/:id/train")
  train(@CurrentWorkspace() workspaceId: string, @Param("id", flagId()) id: string, @Body() dto: TrainFlagDto) {
    return this.svc.train(workspaceId, id, dto);
  }

  @Post("flags/:id/dismiss")
  dismiss(@CurrentWorkspace() workspaceId: string, @Param("id", flagId()) id: string) {
    return this.svc.dismiss(workspaceId, id);
  }

  @Patch("corrections/:id")
  updateCorrection(@CurrentWorkspace() workspaceId: string, @Param("id", correctionId()) id: string, @Body() dto: UpdateCorrectionDto) {
    return this.svc.updateCorrection(workspaceId, id, dto);
  }
}
