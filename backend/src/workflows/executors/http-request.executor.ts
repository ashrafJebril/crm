import { Injectable } from "@nestjs/common";
import * as http from "node:http";
import * as https from "node:https";
import { readJsonPath } from "../json-path";
import { checkUrl, pinnedLookup, Resolver } from "../ssrf-guard";
import { HttpRequestConfig } from "../workflow-steps";
import { resolveVariables, RunContext } from "../workflow-variables";
import { StepOutcome } from "./step-outcome";

export const HTTP_TIMEOUT_MS = 10_000;
export const HTTP_MAX_RESPONSE_BYTES = 1_000_000;
/** Headers a step may not set (hop-by-hop / routing). */
const FORBIDDEN_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding", "upgrade", "te", "trailer", "keep-alive", "proxy-authorization"]);

export interface HttpPerformInput {
  url: URL;
  address: string;
  family: number;
  method: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}
export interface HttpPerformResult {
  status: number;
  body: string;
  contentType: string | null;
}

/**
 * `http_request`: calls an external URL with {{variables}} in the URL,
 * headers and body. SSRF-guarded (http/https only; private, loopback and
 * link-local addresses refused after DNS resolution; the connection is pinned
 * to the checked address; redirects are not followed). 10 s timeout, 1 MB
 * response cap. A 2xx answer takes `next`; anything else (non-2xx, timeout,
 * refused URL, network error) takes the failure lane. The status is saved to
 * `saveStatusAs` and JSONPath mappings into run variables either way.
 */
@Injectable()
export class HttpRequestExecutor {
  /** Overridable in specs. */
  resolver?: Resolver;

  async execute(_workspaceId: string, config: HttpRequestConfig, context: RunContext): Promise<StepOutcome> {
    const rawUrl = resolveVariables(config.url, context).trim();
    const method = config.method;
    const headers: Record<string, string> = {};
    for (const h of (config.headers ?? []).slice(0, 10)) {
      const key = h.key.trim();
      if (!key || FORBIDDEN_HEADERS.has(key.toLowerCase())) continue;
      headers[key] = resolveVariables(h.value, context).replace(/[\r\n]+/g, " ");
    }
    let body: string | undefined;
    if (method !== "GET" && method !== "DELETE" && config.body) {
      body = resolveVariables(config.body, context);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
        headers["Content-Type"] = config.contentType || "application/json";
      }
    }

    const vars: Record<string, unknown> = {};
    let checked: Awaited<ReturnType<typeof checkUrl>>;
    try {
      checked = await checkUrl(rawUrl, this.resolver);
    } catch (e) {
      return { output: { ok: false, error: (e as Error).message, url: rawUrl }, failed: true };
    }

    let res: HttpPerformResult;
    try {
      res = await this.perform({ ...checked, method, headers, body, timeoutMs: HTTP_TIMEOUT_MS });
    } catch (e) {
      if (config.saveStatusAs) vars[config.saveStatusAs] = 0;
      return { output: { ok: false, error: (e as Error).message, url: rawUrl }, vars, failed: true };
    }

    let json: unknown = undefined;
    try {
      json = res.body ? JSON.parse(res.body) : undefined;
    } catch {
      json = undefined;
    }
    if (config.saveStatusAs) vars[config.saveStatusAs] = res.status;
    for (const m of (config.mappings ?? []).slice(0, 10)) {
      if (!m.path || !m.var) continue;
      try {
        const v = json === undefined ? (m.path.trim() === "$" ? res.body : undefined) : readJsonPath(json, m.path);
        vars[m.var] = v === undefined ? null : v;
      } catch {
        vars[m.var] = null;
      }
    }
    const ok = res.status >= 200 && res.status < 300;
    return {
      output: { ok, status: res.status, body: json !== undefined ? json : res.body.slice(0, 2000) },
      vars,
      failed: !ok,
    };
  }

  /** The actual request (http/https with the pinned address). */
  perform(input: HttpPerformInput): Promise<HttpPerformResult> {
    return new Promise((resolve, reject) => {
      const mod = input.url.protocol === "https:" ? https : http;
      const req = mod.request(
        input.url,
        {
          method: input.method,
          headers: { "User-Agent": "tkana-workflows/1.0", ...input.headers },
          lookup: pinnedLookup(input.address, input.family) as never,
          timeout: input.timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > HTTP_MAX_RESPONSE_BYTES) {
              req.destroy(new Error("The response is too large (max 1 MB)"));
              return;
            }
            chunks.push(c);
          });
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8"),
              contentType: (res.headers["content-type"] as string | undefined) ?? null,
            }),
          );
          res.on("error", reject);
        },
      );
      req.on("timeout", () => req.destroy(new Error("The request timed out (10 s)")));
      req.on("error", reject);
      if (input.body !== undefined) req.write(input.body);
      req.end();
    });
  }
}
