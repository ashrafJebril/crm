import { Controller, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import { SuperAdminGuard } from "../admin/super-admin.guard";
import { WebhookRawService } from "./webhook-raw.service";

/**
 * respond.io parity (parity:meta): super-admin replay of a stored Meta
 * webhook body. Safe to repeat: inbound messages dedupe on their mid.
 */
@Controller("admin/webhook-raw")
@UseGuards(SuperAdminGuard)
export class WebhookRawController {
  constructor(private readonly raw: WebhookRawService) {}

  @Post(":id/replay")
  @HttpCode(200)
  replay(@Param("id") id: string) {
    return this.raw.replay(id);
  }
}
