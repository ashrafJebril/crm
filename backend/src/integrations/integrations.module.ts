import { Module } from "@nestjs/common";
import { AiHandoffService } from "./ai-handoff.service";
import { FacebookController } from "./facebook.controller";
import { FacebookService } from "./facebook.service";
import { InstagramController } from "./instagram.controller";
import { InstagramService } from "./instagram.service";
import { WhatsAppController } from "./whatsapp.controller";
import { WhatsAppService } from "./whatsapp.service";
import { ZernioController } from "./zernio.controller";
import { ZernioService } from "./zernio.service";
import { ZernioClient } from "./zernio.client";
import { MetaWebhooksController } from "./meta-webhooks.controller";
import { MetaWebhooksService } from "./meta-webhooks.service";
import { MetaAppController } from "./meta-app.controller";
import { MetaComplianceService } from "./meta-compliance.service";
import { HjzWebhooksController } from "./hjz-webhooks.controller";
import { HjzWebhooksService } from "./hjz-webhooks.service";
import { LWebhooksController } from "./l-webhooks.controller";
import { LWebhooksService } from "./l-webhooks.service";
import { LAgentService } from "./l-agent.service";
import { AgentAutoReplyService } from "./agent-auto-reply.service";
import { LAgentSetupService } from "./l-agent-setup.service";
import { LConfigController } from "./l-config.controller";
import { LJoteckClient } from "./l-joteck.client";
import { LAgentResolverService } from "./l-agent-resolver.service";
import { LKnowledgeService } from "./l-knowledge.service";
import { LToolsService } from "./l-tools.service";
import { LMcpService } from "./l-mcp.service";
import { McpTokenController } from "./mcp-token.controller";
import { McpTokenService } from "./mcp-token.service";
import { TiremallWebhooksController } from "./tiremall-webhooks.controller";
import { TiremallWebhooksService } from "./tiremall-webhooks.service";
import { LoyaltyOtpController } from "./loyalty-otp.controller";
import { LoyaltyOtpService } from "./loyalty-otp.service";
import { LoyaltyOtpLedger } from "./loyalty-otp-ledger";
import { SamemhaOrderController } from "./samemha-order.controller";
import { SamemhaOrderService } from "./samemha-order.service";
import { AiBridgeService } from "./ai-bridge.service";
import { AiReplyController } from "./ai-reply.controller";
import { MediaModule } from "../media/media.module";
import { RealtimeModule } from "../realtime/realtime.module";
import { TicketsModule } from "../tickets/tickets.module";
import { WorkspacesModule } from "../workspaces/workspaces.module";
import { CampaignTrackingModule } from "../campaigns/tracking/campaign-tracking.module";
import { AdAttributionModule } from "../ad-attribution/ad-attribution.module";
import { AgentReplyGate } from "../agent/agent-reply-gate";

@Module({
  imports: [MediaModule, RealtimeModule, TicketsModule, WorkspacesModule, CampaignTrackingModule, AdAttributionModule],
  controllers: [
    FacebookController,
    InstagramController,
    WhatsAppController,
    ZernioController,
    MetaWebhooksController,
    MetaAppController,
    HjzWebhooksController,
    LWebhooksController,
    LConfigController,
    McpTokenController,
    TiremallWebhooksController,
    // Loyalty OTP: inert until LOYALTY_OTP_SECRET + LOYALTY_OTP_WORKSPACE_ID are set.
    LoyaltyOtpController,
    // Samemha order alerts: inert until SAMEMHA_ORDER_SECRET + SAMEMHA_ORDER_PHONES are set.
    SamemhaOrderController,
    // Inert until KEWY_AI_URL + KEWY_AI_WEBHOOK_SECRET are set: without them
    // AiBridgeService reports unconfigured and every signature check fails.
    AiReplyController,
  ],
  providers: [
    // SP-22: Telegram/web-chat auto-reply (registers with the global inbound sink).
    AgentAutoReplyService,
    FacebookService,
    InstagramService,
    WhatsAppService,
    ZernioService,
    ZernioClient,
    MetaWebhooksService,
    MetaComplianceService,
    HjzWebhooksService,
    LWebhooksService,
    LAgentService,
    LJoteckClient,
    LAgentResolverService,
    LKnowledgeService,
    LToolsService,
    LMcpService,
    LAgentSetupService,
    McpTokenService,
    TiremallWebhooksService,
    LoyaltyOtpService,
    // Also read by ZernioService.handleEvent, so OTP statuses skip the inbox.
    LoyaltyOtpLedger,
    SamemhaOrderService,
    AiBridgeService,
    AiHandoffService,
    // SP-20: every automatic reply path asks the gate first.
    AgentReplyGate,
  ],
  exports: [
    FacebookService,
    InstagramService,
    WhatsAppService,
    ZernioService,
    // TemplatesModule talks to the WhatsApp template endpoints directly.
    ZernioClient,
    AiBridgeService,
    LAgentService,
    LAgentSetupService,
    McpTokenService,
    // SP-21: deleting a migrated l document with its knowledge source.
    LKnowledgeService,
    // The knowledge screens call l's knowledge API and resolve the agent whose guidelines they edit.
    LJoteckClient,
    LAgentResolverService,
    // SP-20: the sandbox (Task 2) shows the gate decision.
    AgentReplyGate,
    // SP-23: connectors register their proxy as an l MCP server.
    LMcpService,
  ],
})
export class IntegrationsModule {}
