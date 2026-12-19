import { Body, Controller, Get, Param, Post, Put, Query } from "@nestjs/common";
import { CurrentWorkspace } from "../common/current-workspace.decorator";
import { CapiService, type CapiSettingsInput } from "./capi.service";

/** respond.io parity — Meta Conversions API settings and the outbox monitor. */
@Controller()
export class CapiController {
  constructor(private readonly capi: CapiService) {}

  /** The settings; the token is never returned (`hasToken` / `tokenSource` only). */
  @Get("settings/capi")
  getSettings(@CurrentWorkspace() workspaceId: string) {
    return this.capi.settingsDto(workspaceId);
  }

  @Put("settings/capi")
  putSettings(@CurrentWorkspace() workspaceId: string, @Body() body: CapiSettingsInput) {
    return this.capi.updateSettings(workspaceId, body);
  }

  /** Sends a test Purchase with the test event code; returns Meta's response. */
  @Post("settings/capi/test")
  test(
    @CurrentWorkspace() workspaceId: string,
    @Body() body: { testEventCode?: string | null; value?: number; currency?: string; conversationId?: string | null },
  ) {
    return this.capi.sendTest(workspaceId, body ?? {});
  }

  @Get("capi/events")
  events(
    @CurrentWorkspace() workspaceId: string,
    @Query("status") status?: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
  ) {
    return this.capi.listEvents(workspaceId, { status, page, pageSize });
  }

  @Post("capi/events/:id/retry")
  retry(@CurrentWorkspace() workspaceId: string, @Param("id") id: string) {
    return this.capi.retry(workspaceId, id);
  }
}
