import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { CurrentViewer, CurrentWorkspace } from "../common/current-workspace.decorator";
import type { Viewer } from "../permissions/visibility";
import { CreateWorkflowDto, ListRunsQuery, TestWorkflowDto, TriggerWorkflowDto, UpdateWorkflowDto } from "./workflows.dto";
import { WorkflowsService } from "./workflows.service";

@Controller("workflows")
export class WorkflowsController {
  constructor(private readonly svc: WorkflowsService) {}

  @Get()
  list(@CurrentWorkspace() workspaceId: string) {
    return this.svc.list(workspaceId);
  }

  /** Parity: import an exported workflow as a draft (body = the export document). */
  @Post("import")
  importWorkflow(@CurrentWorkspace() workspaceId: string, @Body() body: Record<string, unknown>) {
    return this.svc.importDoc(workspaceId, body);
  }

  /** Parity: take a contact out of one run (allowManualStop, or workflow managers). */
  @Post("runs/:runId/stop")
  stopRun(@CurrentWorkspace() workspaceId: string, @Param("runId") runId: string, @CurrentViewer() viewer: Viewer) {
    return this.svc.stopRun(workspaceId, runId, viewer);
  }

  @Get(":id")
  get(@CurrentWorkspace() workspaceId: string, @Param("id") id: string) {
    return this.svc.get(workspaceId, id);
  }

  @Post()
  create(@CurrentWorkspace() workspaceId: string, @Body() dto: CreateWorkflowDto) {
    return this.svc.create(workspaceId, dto);
  }

  @Patch(":id")
  update(
    @CurrentWorkspace() workspaceId: string,
    @Param("id") id: string,
    @Body() dto: UpdateWorkflowDto,
  ) {
    return this.svc.update(workspaceId, id, dto);
  }

  @Delete(":id")
  remove(@CurrentWorkspace() workspaceId: string, @Param("id") id: string) {
    return this.svc.remove(workspaceId, id);
  }

  @Post(":id/activate")
  activate(@CurrentWorkspace() workspaceId: string, @Param("id") id: string) {
    return this.svc.activate(workspaceId, id);
  }

  @Post(":id/deactivate")
  deactivate(@CurrentWorkspace() workspaceId: string, @Param("id") id: string) {
    return this.svc.deactivate(workspaceId, id);
  }

  /** Parity: Stopped — every contact inside leaves. */
  @Post(":id/stop")
  stop(@CurrentWorkspace() workspaceId: string, @Param("id") id: string) {
    return this.svc.stop(workspaceId, id);
  }

  @Post(":id/duplicate")
  duplicate(@CurrentWorkspace() workspaceId: string, @Param("id") id: string) {
    return this.svc.duplicate(workspaceId, id);
  }

  @Get(":id/export")
  exportWorkflow(@CurrentWorkspace() workspaceId: string, @Param("id") id: string) {
    return this.svc.exportDoc(workspaceId, id);
  }

  @Get(":id/stats")
  stats(@CurrentWorkspace() workspaceId: string, @Param("id") id: string) {
    return this.svc.stats(workspaceId, id);
  }

  /** Parity: start a published Manual-trigger workflow for a contact (API / AI). */
  @Post(":id/trigger")
  trigger(
    @CurrentWorkspace() workspaceId: string,
    @Param("id") id: string,
    @Body() dto: TriggerWorkflowDto,
    @CurrentViewer() viewer: Viewer,
  ) {
    return this.svc.triggerManual(workspaceId, id, dto, viewer);
  }

  @Post(":id/test")
  test(
    @CurrentWorkspace() workspaceId: string,
    @Param("id") id: string,
    @Body() dto: TestWorkflowDto,
  ) {
    return this.svc.test(workspaceId, id, dto);
  }

  @Get(":id/runs")
  listRuns(
    @CurrentWorkspace() workspaceId: string,
    @Param("id") id: string,
    @CurrentViewer() viewer: Viewer,
    @Query() query: ListRunsQuery,
  ) {
    const q = query ?? {};
    return q.paged ? this.svc.listRunsPaged(workspaceId, id, viewer, q) : this.svc.listRuns(workspaceId, id, viewer, q);
  }

  @Get(":id/runs/:runId")
  getRun(
    @CurrentWorkspace() workspaceId: string,
    @Param("id") id: string,
    @Param("runId") runId: string,
    @CurrentViewer() viewer: Viewer,
  ) {
    return this.svc.getRun(workspaceId, id, runId, viewer);
  }
}

/** Parity: a contact's workflow runs (the inbox contact panel: active runs + Stop). */
@Controller("contacts")
export class ContactWorkflowRunsController {
  constructor(private readonly svc: WorkflowsService) {}

  @Get(":id/workflow-runs")
  list(
    @CurrentWorkspace() workspaceId: string,
    @Param("id") id: string,
    @CurrentViewer() viewer: Viewer,
    @Query("active") active?: string,
  ) {
    return this.svc.contactRuns(workspaceId, id, viewer, active === "1" || active === "true");
  }
}
