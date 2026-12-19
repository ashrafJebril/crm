import { Module } from "@nestjs/common";
import { ContactsModule } from "../contacts/contacts.module";
import { CustomFieldsModule } from "../custom-fields/custom-fields.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { RealtimeModule } from "../realtime/realtime.module";
import { TicketsModule } from "../tickets/tickets.module";
import { AskAgentExecutor } from "./executors/ask-agent.executor";
import { HttpRequestExecutor } from "./executors/http-request.executor";
import { NotifyStaffExecutor } from "./executors/notify-staff.executor";
import { ParityStepExecutors } from "./executors/parity-steps.executor";
import { SendWhatsappExecutor } from "./executors/send-whatsapp.executor";
import { SendWhatsappTemplateExecutor } from "./executors/send-whatsapp-template.executor";
import { UpdateDataExecutor } from "./executors/update-data.executor";
import { WorkflowMessageSender } from "./executors/workflow-message-sender";
import { WorkflowDispatchService } from "./workflow-dispatch.service";
import { WorkflowFactsService } from "./workflow-facts.service";
import { WorkflowRunPollerScheduler } from "./workflow-run-poller.scheduler";
import { WorkflowRunnerService } from "./workflow-runner.service";
import { WorkflowWebhookSignatureGuard } from "./workflow-webhook-signature.guard";
import { ContactWorkflowRunsController, WorkflowsController } from "./workflows.controller";
import { WorkflowsService } from "./workflows.service";
import { WorkflowsWebhookController } from "./workflows-webhook.controller";

@Module({
  imports: [IntegrationsModule, ContactsModule, TicketsModule, NotificationsModule, CustomFieldsModule, RealtimeModule],
  controllers: [WorkflowsController, ContactWorkflowRunsController, WorkflowsWebhookController],
  providers: [
    WorkflowsService,
    WorkflowDispatchService,
    WorkflowRunnerService,
    WorkflowRunPollerScheduler,
    WorkflowWebhookSignatureGuard,
    SendWhatsappExecutor,
    SendWhatsappTemplateExecutor,
    AskAgentExecutor,
    UpdateDataExecutor,
    // SP-24
    NotifyStaffExecutor,
    // respond.io parity
    WorkflowMessageSender,
    WorkflowFactsService,
    HttpRequestExecutor,
    ParityStepExecutors,
  ],
  // SP-24: the lifecycle service writes system workflows through WorkflowsService.
  exports: [WorkflowDispatchService, WorkflowRunnerService, WorkflowsService],
})
export class WorkflowsModule {}
