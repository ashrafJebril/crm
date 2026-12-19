import { graphVersion, metaGraphBase, type FetchLike } from "../whatsapp/meta-graph.client";
import { UNKNOWN, type PageHealth, type RawHealthRead, type SignalError } from "./health-model";

/**
 * parity:meta — Meta-direct Facebook Page / Instagram channel health:
 *  - token: `debug_token` with the app token when META_APP_ID/SECRET are set
 *    (validity, expiry, scopes), else a cheap `GET /me` (validity only);
 *  - subscription: `GET /{page}/subscribed_apps` (our app, its fields);
 *  - refresh permissions: `POST /{page}/subscribed_apps` with every field
 *    the inbox needs (`resubscribePage`).
 * Instagram's DMs reach us through its linked Page's subscription, so the
 * IG channel reads that Page. Tokens travel in the Authorization header
 * (debug_token's input_token is a query value Graph requires). Graph error
 * text is never kept. Never throws.
 */

/** Page webhook fields the CRM inbox relies on. */
export const PAGE_SUBSCRIBED_FIELDS = [
  "messages",
  "messaging_postbacks",
  "messaging_referrals",
  "messaging_handovers",
  "message_deliveries",
  "message_reads",
  "message_echoes",
  "message_reactions",
  "feed",
  "mention",
] as const;

/** Missing any of these is `partial` (the rest are nice to have). */
export const PAGE_REQUIRED_FIELDS = ["messages", "message_echoes", "message_reads", "message_deliveries", "messaging_referrals"];

/** Scopes Messenger + Instagram messaging need (checked only when debug_token reports scopes). */
export const PAGE_REQUIRED_SCOPES: Record<"facebook" | "instagram", string[]> = {
  facebook: ["pages_messaging", "pages_manage_metadata"],
  instagram: ["instagram_manage_messages", "pages_manage_metadata"],
};

const OAUTH_CODES = new Set([102, 190]);
const PERMISSION_CODES = new Set([10, 200, 210, 230]);

interface GraphFail {
  status: number;
  code: number | null;
}

async function graph<T>(
  fetchImpl: FetchLike,
  method: "GET" | "POST",
  path: string,
  token: string | null,
  query: Record<string, string> = {},
): Promise<{ ok: true; body: T } | { ok: false; fail: GraphFail }> {
  const url = new URL(`${metaGraphBase()}/${graphVersion()}${path}`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  try {
    const res = await fetchImpl(url.toString(), {
      method,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => undefined)) as T & { error?: { code?: unknown } };
    if (!res.ok) {
      const code = typeof body?.error?.code === "number" ? body.error.code : null;
      return { ok: false, fail: { status: res.status, code } };
    }
    return { ok: true, body };
  } catch {
    return { ok: false, fail: { status: 0, code: null } };
  }
}

function errorKey(f: GraphFail): Exclude<SignalError, null> {
  if (f.code !== null && (PERMISSION_CODES.has(f.code) || OAUTH_CODES.has(f.code))) return "permission_denied";
  return "check_failed";
}

export interface PageCreds {
  accessToken?: string;
  /** The channel's own id (Page id, or IG user id). */
  externalId: string | null;
}

export async function readPageToken(
  fetchImpl: FetchLike,
  kind: "facebook" | "instagram",
  token: string,
  app: { appId?: string; appSecret?: string } = {},
): Promise<PageHealth["token"]> {
  const empty = { expiresAt: null, scopes: [] as string[], missingScopes: [] as string[] };
  if (app.appId && app.appSecret) {
    const r = await graph<{ data?: { is_valid?: boolean; expires_at?: number; data_access_expires_at?: number; scopes?: string[] } }>(
      fetchImpl,
      "GET",
      "/debug_token",
      `${app.appId}|${app.appSecret}`,
      { input_token: token },
    );
    if (r.ok && r.body?.data && typeof r.body.data.is_valid === "boolean") {
      const d = r.body.data;
      const scopes = Array.isArray(d.scopes) ? d.scopes.filter((s): s is string => typeof s === "string") : [];
      const expiresAt = typeof d.expires_at === "number" && d.expires_at > 0 ? new Date(d.expires_at * 1000).toISOString() : null;
      return {
        value: d.is_valid ? "valid" : "invalid",
        expiresAt,
        scopes,
        missingScopes: d.is_valid && scopes.length ? PAGE_REQUIRED_SCOPES[kind].filter((s) => !scopes.includes(s)) : [],
        error: null,
      };
    }
    // debug_token unavailable: fall back to /me.
  }
  const me = await graph<{ id?: string }>(fetchImpl, "GET", "/me", token, { fields: "id" });
  if (me.ok && me.body?.id) return { value: "valid", ...empty, error: null };
  if (!me.ok && me.fail.code !== null && OAUTH_CODES.has(me.fail.code)) return { value: "invalid", ...empty, error: null };
  return { value: UNKNOWN, ...empty, error: me.ok ? "missing_data" : errorKey(me.fail) };
}

export async function readPageSubscription(
  fetchImpl: FetchLike,
  pageId: string,
  token: string,
  appId?: string,
): Promise<PageHealth["subscription"]> {
  const r = await graph<{ data?: Array<{ id?: string; subscribed_fields?: string[] }> }>(
    fetchImpl,
    "GET",
    `/${encodeURIComponent(pageId)}/subscribed_apps`,
    token,
  );
  if (!r.ok) return { value: UNKNOWN, fields: [], missingFields: [], error: errorKey(r.fail) };
  const apps = Array.isArray(r.body?.data) ? r.body!.data! : [];
  const ours = appId ? apps.find((a) => String(a?.id ?? "") === appId) : apps[0];
  if (!ours) return { value: "not_subscribed", fields: [], missingFields: [...PAGE_REQUIRED_FIELDS], error: null };
  const fields = Array.isArray(ours.subscribed_fields) ? ours.subscribed_fields.filter((f): f is string => typeof f === "string") : [];
  const missingFields = PAGE_REQUIRED_FIELDS.filter((f) => !fields.includes(f));
  return { value: missingFields.length ? "partial" : "subscribed", fields, missingFields, error: null };
}

/**
 * The whole read. `pageId` is the Page to check the subscription on (the
 * Page itself, or an IG channel's linked Page; null → subscription unknown).
 */
export async function readPageHealth(
  fetchImpl: FetchLike,
  kind: "facebook" | "instagram",
  creds: PageCreds,
  pageId: string | null,
  app: { appId?: string; appSecret?: string } = {},
): Promise<RawHealthRead> {
  const base = { provider: "meta" as const, accountId: creds.externalId ?? null, fields: {}, templates: { error: "unsupported" as const } };
  const token = creds.accessToken;
  if (!token) {
    return {
      ...base,
      page: {
        kind,
        pageId,
        token: { value: UNKNOWN, expiresAt: null, scopes: [], missingScopes: [], error: "missing_credentials" },
        subscription: { value: UNKNOWN, fields: [], missingFields: [], error: "missing_credentials" },
      },
    };
  }
  const [tok, sub] = await Promise.all([
    readPageToken(fetchImpl, kind, token, app),
    pageId
      ? readPageSubscription(fetchImpl, pageId, token, app.appId)
      : Promise.resolve<PageHealth["subscription"]>({ value: UNKNOWN, fields: [], missingFields: [], error: "missing_data" }),
  ]);
  return { ...base, page: { kind, pageId, token: tok, subscription: sub } };
}

/** "Refresh permissions": subscribe the Page to our app with every field the inbox needs. */
export async function resubscribePage(
  fetchImpl: FetchLike,
  pageId: string,
  token: string,
): Promise<{ ok: boolean; error: Exclude<SignalError, null> | null }> {
  const r = await graph<{ success?: boolean }>(fetchImpl, "POST", `/${encodeURIComponent(pageId)}/subscribed_apps`, token, {
    subscribed_fields: PAGE_SUBSCRIBED_FIELDS.join(","),
  });
  if (!r.ok) return { ok: false, error: errorKey(r.fail) };
  return r.body?.success === true ? { ok: true, error: null } : { ok: false, error: "missing_data" };
}
