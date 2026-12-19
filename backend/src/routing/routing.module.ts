import { Global, Module } from "@nestjs/common";
import { NotificationsModule } from "../notifications/notifications.module";
import { ASSIGNMENT_SERVICE, CONVERSATION_STATE } from "../parity/parity-contracts";
import { RealtimeModule } from "../realtime/realtime.module";
import { AssignmentService } from "./assignment.service";
import { ClosingCategoriesService } from "./closing-categories.service";
import { CollaboratorsService } from "./collaborators.service";
import { ConversationStateScheduler } from "./conversation-state.scheduler";
import { ConversationStateService } from "./conversation-state.service";
import {
  ClosingCategoriesController,
  ConversationSettingsController,
  RoutingConversationsController,
  TeamsController,
} from "./routing.controller";
import { TeamsService } from "./teams.service";

/**
 * respond.io parity — Conversation state (open/close/snooze/auto-close), closing categories, teams, assignment, collaborators, presence. Owner: parity:routing.
 * Global so the workflow engine and other modules inject its services without import cycles.
 * Presence lives in RealtimeModule (the socket gateway owns the heartbeat).
 */
@Global()
@Module({
  imports: [RealtimeModule, NotificationsModule],
  controllers: [RoutingConversationsController, ConversationSettingsController, ClosingCategoriesController, TeamsController],
  providers: [
    ConversationStateService,
    ConversationStateScheduler,
    ClosingCategoriesService,
    TeamsService,
    AssignmentService,
    CollaboratorsService,
    { provide: CONVERSATION_STATE, useExisting: ConversationStateService },
    { provide: ASSIGNMENT_SERVICE, useExisting: AssignmentService },
  ],
  exports: [
    ConversationStateService,
    AssignmentService,
    CollaboratorsService,
    TeamsService,
    ClosingCategoriesService,
    CONVERSATION_STATE,
    ASSIGNMENT_SERVICE,
  ],
})
export class RoutingModule {}
