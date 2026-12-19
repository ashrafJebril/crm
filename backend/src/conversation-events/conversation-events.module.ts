import { Controller, Get, Global, Module, Param, Query } from "@nestjs/common";
import { CurrentViewer, CurrentWorkspace } from "../common/current-workspace.decorator";
import type { Viewer } from "../permissions/visibility";
import { RealtimeModule } from "../realtime/realtime.module";
import { ConversationEventsService } from "./conversation-events.service";

@Controller("conversations")
export class ConversationEventsController {
  constructor(private readonly svc: ConversationEventsService) {}

  /** System events for the conversation timeline, oldest first. */
  @Get(":id/events")
  list(
    @CurrentWorkspace() workspaceId: string,
    @Param("id") id: string,
    @CurrentViewer() viewer: Viewer,
    @Query("limit") limit?: string,
  ) {
    return this.svc.list(workspaceId, id, viewer, { limit: limit ? Number(limit) || undefined : undefined });
  }
}

/** Global: every feature module records timeline events without importing it. */
@Global()
@Module({
  imports: [RealtimeModule],
  controllers: [ConversationEventsController],
  providers: [ConversationEventsService],
  exports: [ConversationEventsService],
})
export class ConversationEventsModule {}
