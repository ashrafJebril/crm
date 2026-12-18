import { Controller, Get, Param, Query } from "@nestjs/common";
import type { Viewer } from "../permissions/visibility";
import { CurrentViewer, CurrentWorkspace } from "../common/current-workspace.decorator";
import { AdCodesService } from "./ad-codes.service";
import { AdFunnelService } from "./ad-funnel.service";
import { AdSourcesService } from "./ad-sources.service";
import { AdsMetricsService } from "./ads-metrics.service";

/**
 * SP-15 ad sources. `overview`, `codes` and `funnel` are declared before
 * `:id`, so they are never captured as an id.
 */
@Controller("ad-sources")
export class AdSourcesController {
  constructor(
    private readonly svc: AdSourcesService,
    private readonly metrics: AdsMetricsService,
    private readonly adCodes: AdCodesService,
    private readonly adFunnel: AdFunnelService,
  ) {}

  /** The inbox Ad source filter's options (conversations.view). */
  @Get()
  list(@CurrentWorkspace() workspaceId: string) {
    return this.svc.listForFilter(workspaceId);
  }

  /** The Ads tab: totals per currency, the daily chart and one card per ad (reports.view). */
  @Get("overview")
  overview(@CurrentWorkspace() workspaceId: string, @Query("from") from?: string, @Query("to") to?: string) {
    return this.metrics.overview(workspaceId, { from, to });
  }

  /**
   * Conversations per message code (`codes=K1,K2`): the ones whose first
   * customer message carried the code, and how far those customers got in
   * the sales pipeline (reports.view; the pipeline figures also need
   * tickets.view). 400 `ads.codes_invalid`.
   */
  @Get("codes")
  codes(
    @CurrentWorkspace() workspaceId: string,
    @CurrentViewer() viewer: Viewer,
    @Query("from") from?: string,
    @Query("to") to?: string,
    @Query("codes") codes?: string,
  ) {
    return this.adCodes.report(workspaceId, { from, to, codes }, viewer);
  }

  /**
   * Per ad: its conversations, and how many of their customers reached each
   * stage of the sales pipeline (reports.view; the pipeline figures also
   * need tickets.view).
   */
  @Get("funnel")
  funnel(
    @CurrentWorkspace() workspaceId: string,
    @CurrentViewer() viewer: Viewer,
    @Query("from") from?: string,
    @Query("to") to?: string,
  ) {
    return this.adFunnel.ads(workspaceId, { from, to }, viewer);
  }

  /** One ad's card with its daily series (reports.view). 404 `ads.not_found`. */
  @Get(":id")
  detail(
    @CurrentWorkspace() workspaceId: string,
    @Param("id") id: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
  ) {
    return this.metrics.detail(workspaceId, id, { from, to });
  }

  /** The ad's conversations, ANDed with the viewer's conversation scope. */
  @Get(":id/conversations")
  conversations(
    @CurrentWorkspace() workspaceId: string,
    @Param("id") id: string,
    @CurrentViewer() viewer: Viewer,
    @Query("from") from?: string,
    @Query("to") to?: string,
    @Query("cursor") cursor?: string,
    @Query("limit") limit?: string,
  ) {
    return this.svc.conversations(workspaceId, id, viewer, { from, to, cursor, limit });
  }
}
