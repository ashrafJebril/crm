import { Body, Controller, HttpCode, Param, Post, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { Public } from "../auth/public.decorator";
import { WorkflowDispatchService } from "./workflow-dispatch.service";
import { WorkflowWebhookRow, WorkflowWebhookSignatureGuard } from "./workflow-webhook-signature.guard";

@Controller()
export class WorkflowsWebhookController {
  constructor(private readonly dispatch: WorkflowDispatchService) {}

  @Public()
  @UseGuards(WorkflowWebhookSignatureGuard)
  @HttpCode(200)
  @Post("webhooks/workflows/:workflowId")
  async receive(
    @Param("workflowId") _workflowId: string,
    @Body() body: Record<string, unknown>,
    @Req() req: Request & { workflow?: WorkflowWebhookRow },
  ) {
    const workflow = req.workflow;
    if (!workflow || workflow.status !== "active") {
      return { ok: true, skipped: true };
    }
    const cfg = (workflow.triggerConfig ?? {}) as { identifier?: unknown; variables?: unknown[] };
    // Parity: a contact lookup / variable mapping is configured → the webhook path.
    if (cfg.identifier || (Array.isArray(cfg.variables) && cfg.variables.length)) {
      const res = await this.dispatch.startWebhookRun(workflow, body ?? {});
      if (res === "no_contact") return { ok: true, skipped: true, reason: "contact_not_found" };
      return res ? { ok: true } : { ok: true, skipped: true };
    }
    // Dropped while the workspace is payment-locked; 200 so senders do not retry.
    const run = await this.dispatch.startTriggeredRun(workflow, body);
    return run ? { ok: true } : { ok: true, skipped: true };
  }
}
