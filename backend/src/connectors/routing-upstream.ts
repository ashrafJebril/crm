import { Injectable } from "@nestjs/common";
import { HttpConnectorUpstream, type ConnectorUpstream, type UpstreamCallResult, type UpstreamTarget } from "./connector-upstream";
import type { UpstreamTool } from "./connector-tools";
import { OdooUpstream } from "./odoo/odoo-upstream";

/** Sends Odoo targets to the in-process upstream, everything else over MCP/HTTP. */
@Injectable()
export class RoutingUpstream implements ConnectorUpstream {
  constructor(
    private readonly http: HttpConnectorUpstream,
    private readonly odoo: OdooUpstream,
  ) {}

  private pick(target: UpstreamTarget): ConnectorUpstream {
    return target.provider === "odoo" ? this.odoo : this.http;
  }

  initialize(target: UpstreamTarget) {
    return this.pick(target).initialize(target);
  }

  listTools(target: UpstreamTarget): Promise<UpstreamTool[]> {
    return this.pick(target).listTools(target);
  }

  callTool(target: UpstreamTarget, name: string, args: Record<string, unknown>): Promise<UpstreamCallResult> {
    return this.pick(target).callTool(target, name, args);
  }
}
