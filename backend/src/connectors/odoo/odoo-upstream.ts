import { Injectable } from "@nestjs/common";
import { UPSTREAM_RESPONSE_MAX_BYTES } from "../connector-catalog";
import {
  UpstreamAuthError,
  UpstreamError,
  type ConnectorUpstream,
  type UpstreamCallResult,
  type UpstreamTarget,
} from "../connector-upstream";
import type { UpstreamTool } from "../connector-tools";
import { OdooClient } from "./odoo-client";
import { ODOO_TOOLS, runOdooTool, type OdooSession } from "./odoo-tools";

export interface OdooCredentials {
  db: string;
  login: string;
  apiKey: string;
  uid: number | null;
}

const FIELDS_TTL_MS = 10 * 60 * 1000;
const NOT_INSTALLED = "Odoo Sales is not installed";

/** Cuts text to at most `max` UTF-8 bytes without splitting a character. */
function cutUtf8(text: string, max: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= max) return { text, truncated: false };
  let end = max;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return { text: buf.subarray(0, end).toString("utf8"), truncated: true };
}

/** In-process "upstream" that answers the Odoo tools over JSON-RPC. */
@Injectable()
export class OdooUpstream implements ConnectorUpstream {
  /** Specs may swap the client. */
  client: OdooClient = new OdooClient();
  /** Specs may swap the clock. */
  now: () => number = Date.now;
  private readonly fieldCache = new Map<string, { at: number; fields: Set<string> }>();

  private creds(target: UpstreamTarget): OdooCredentials {
    if (!target.odoo) throw new UpstreamError("odoo_credentials_missing");
    return target.odoo;
  }

  async initialize(target: UpstreamTarget): Promise<{ serverName: string | null; accountLabel?: string | null; uid?: number }> {
    const c = this.creds(target);
    const uid = await this.client.authenticate(target.url, c.db, c.login, c.apiKey);
    let accountLabel: string = c.login;
    try {
      const rows = await this.client.executeKw<Array<{ company_id?: unknown }>>(
        target.url,
        { db: c.db, uid, apiKey: c.apiKey },
        "res.users",
        "read",
        [[uid]],
        { fields: ["company_id"] },
      );
      const company = rows?.[0]?.company_id;
      if (Array.isArray(company) && typeof company[1] === "string" && company[1]) accountLabel = company[1];
    } catch {
      // keep the login
    }
    return { serverName: "Odoo", uid, accountLabel };
  }

  /** Logs in with the stored key (a refused key throws UpstreamAuthError). */
  private authenticate(target: UpstreamTarget, c: OdooCredentials): Promise<number> {
    return this.client.authenticate(target.url, c.db, c.login, c.apiKey);
  }

  /** Authenticates first, so a rescan checks the credentials. */
  async listTools(target: UpstreamTarget): Promise<UpstreamTool[]> {
    await this.authenticate(target, this.creds(target));
    return [...ODOO_TOOLS];
  }

  private session(target: UpstreamTarget, c: OdooCredentials, uid: number): OdooSession {
    const auth = { db: c.db, uid, apiKey: c.apiKey };
    return {
      kw: (model, method, args, kwargs) => this.client.executeKw(target.url, auth, model, method, args, kwargs),
      fieldsOf: async (model) => {
        const key = `${target.url}|${c.db}|${c.login}|${model}`;
        const hit = this.fieldCache.get(key);
        if (hit && this.now() - hit.at < FIELDS_TTL_MS) return hit.fields;
        try {
          const raw = await this.client.executeKw<Record<string, unknown>>(target.url, auth, model, "fields_get", [], {
            attributes: ["type"],
          });
          const fields = new Set(Object.keys(raw ?? {}));
          this.fieldCache.set(key, { at: this.now(), fields });
          return fields;
        } catch (e) {
          if (e instanceof UpstreamError && e.reason === "odoo_app_missing") return new Set<string>();
          throw e;
        }
      },
    };
  }

  private async run(target: UpstreamTarget, c: OdooCredentials, uid: number, name: string, args: Record<string, unknown>) {
    try {
      return await runOdooTool(this.session(target, c, uid), name, args);
    } catch (e) {
      if (e instanceof UpstreamError && e.reason === "odoo_app_missing") return { ok: false as const, error: NOT_INSTALLED };
      throw e;
    }
  }

  async callTool(target: UpstreamTarget, name: string, args: Record<string, unknown>): Promise<UpstreamCallResult> {
    const c = this.creds(target);
    const auth = () => this.authenticate(target, c);
    let result;
    try {
      result = await this.run(target, c, c.uid ?? (await auth()), name, args);
    } catch (e) {
      if (!(e instanceof UpstreamAuthError)) throw e;
      result = await this.run(target, c, await auth(), name, args);
    }
    const raw = result.ok ? JSON.stringify(result.data) ?? "null" : result.error;
    const { text, truncated } = cutUtf8(raw, UPSTREAM_RESPONSE_MAX_BYTES);
    return { content: [{ type: "text", text }], isError: !result.ok, truncated };
  }
}
