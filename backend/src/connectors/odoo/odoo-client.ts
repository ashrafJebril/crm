import { UPSTREAM_RESPONSE_MAX_BYTES } from "../connector-catalog";
import { UpstreamAuthError, UpstreamError } from "../connector-upstream";
import { parseConnectorUrl, safeFetch, type SafeFetchDeps } from "../safe-fetch";

/** The URL policy plus origin-only normalisation (path, query, hash dropped). */
export function normalizeOdooUrl(raw: string, env?: NodeJS.ProcessEnv): string {
  return parseConnectorUrl(raw, { trusted: true, env }).origin;
}

interface RpcError {
  message?: unknown;
  data?: { name?: unknown; message?: unknown };
}

/**
 * Minimal Odoo JSON-RPC (`/jsonrpc`) client over safeFetch. Odoo error text
 * never leaves this class (only short reason codes), and the API key is
 * never put in an error or log line.
 */
export class OdooClient {
  private seq = 0;

  constructor(private readonly deps?: SafeFetchDeps) {}

  private async call(baseUrl: string, params: Record<string, unknown>): Promise<unknown> {
    const body = JSON.stringify({ jsonrpc: "2.0", method: "call", params, id: ++this.seq });
    const res = await safeFetch(
      `${baseUrl}/jsonrpc`,
      { method: "POST", headers: { "content-type": "application/json" }, body, trusted: true, maxBytes: 4 * UPSTREAM_RESPONSE_MAX_BYTES },
      this.deps,
    );
    if (res.status < 200 || res.status >= 300) throw new UpstreamError(`http_${res.status}`);
    let msg: { result?: unknown; error?: RpcError } | null;
    try {
      msg = JSON.parse(res.body);
    } catch {
      throw new UpstreamError("not_odoo");
    }
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) throw new UpstreamError("not_odoo");
    if (msg.error && typeof msg.error === "object") {
      if (msg.error.data?.name === "odoo.exceptions.AccessDenied") throw new UpstreamAuthError(403);
      const text = typeof msg.error.data?.message === "string" ? msg.error.data.message : "";
      if (/Object .* doesn't exist|KeyError/.test(text)) throw new UpstreamError("odoo_app_missing");
      throw new UpstreamError("odoo_error");
    }
    if (!("result" in msg)) throw new UpstreamError("not_odoo");
    return msg.result;
  }

  async authenticate(baseUrl: string, db: string, login: string, apiKey: string): Promise<number> {
    const result = await this.call(baseUrl, { service: "common", method: "authenticate", args: [db, login, apiKey, {}] });
    if (typeof result !== "number" || !result) throw new UpstreamAuthError(401);
    return result;
  }

  async executeKw<T = unknown>(
    baseUrl: string,
    auth: { db: string; uid: number; apiKey: string },
    model: string,
    method: string,
    args: unknown[],
    kwargs?: Record<string, unknown>,
  ): Promise<T> {
    const result = await this.call(baseUrl, {
      service: "object",
      method: "execute_kw",
      args: [auth.db, auth.uid, auth.apiKey, model, method, args, kwargs ?? {}],
    });
    return result as T;
  }
}
