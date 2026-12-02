# Odoo Connector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an Odoo connector whose six read-only tools (customers, products, orders) reach the Kewy agent in `l` through the existing connector proxy.

**Architecture:** An in-process `OdooUpstream` implements the existing `ConnectorUpstream` interface by calling Odoo's `/jsonrpc` external API over `safeFetch`. A `RoutingUpstream` becomes the `CONNECTOR_UPSTREAM` provider and sends Odoo targets to `OdooUpstream`, everything else to the existing `HttpConnectorUpstream`. Credentials are sealed in the existing `headersEnc` column; no schema change; no change in `l`.

**Tech Stack:** NestJS + Prisma + Jest (backend, `backend/`), React + Vite + Vitest (frontend, repo root).

**Spec:** `docs/superpowers/specs/2026-12-02-odoo-connector-design.md`

**Branch:** `feat/custom-connector-only` (this work builds on its last commit).

## Global Constraints

- Provider key `odoo`; display name `{ en: "Odoo", ar: "أودو" }`; new `AuthKind` value `"apikey"`.
- Read only: no Odoo method other than `authenticate`, `search_read`, `read`, `fields_get`, `search_count` is ever called.
- `limit` defaults to 10, max 50. Searches are case-insensitive (`ilike`).
- Tools read only the fields listed in the spec's tool table, intersected with the fields the Odoo instance actually has.
- URL policy unchanged: `parseConnectorUrl` rules (https, ports 443/8443, public host). The only relaxation is the existing non-production loopback `http://localhost|127.0.0.1` exception, reached by passing `trusted: true` (in `safe-fetch.ts`, `trusted` does nothing else).
- Odoo error text and tracebacks never reach the agent, logs, or API responses verbatim; only short reason codes.
- Credentials are never returned by any API after save; `sealJson` is the only way they are stored.
- One non-disconnected Odoo connector per workspace (`active` or `needs_reconnect`).
- Backend tests: `cd backend && npx jest <path>`; frontend tests: `npx vitest run <path>`; backend types: `cd backend && ./node_modules/.bin/tsc --noEmit -p .`; frontend types: `npx tsc --noEmit -p tsconfig.app.json`.

## Review Focus

1. **Odoo instance without the Sales or Inventory app** → order tools return "Odoo Sales is not installed"; product tools simply omit available quantity. Pinned in Task 3 (`fieldsOf` filtering) and Task 2 (`odoo_app_missing`).
2. **Fields that differ by Odoo version** (e.g. `mobile`, `delivery_status`) → never cause an "Invalid field" error; missing fields are skipped. Pinned in Task 3.
3. **API key revoked in Odoo after connecting** → first failing call re-authenticates once, then the connector shows "needs reconnect" and Reconnect reopens the Odoo form on the same row. Pinned in Tasks 4, 5, 6.
4. **Business enters `https://erp.example.com:8069` or an `http://` address** → refused with the existing `connectors.unsafe_url` reason, nothing stored. Pinned in Task 5.
5. **A customer's name or note in Odoo containing instructions** → results still carry `VENDOR_TEXT_NOTICE`. Pinned in Task 6.

---

### Task 1: Catalog entry, provider keys and error code

**Files:**
- Modify: `backend/src/connectors/connector-catalog.ts` (types `GalleryProvider`, `AuthKind`; new entry before `custom`)
- Modify: `backend/src/skills/skill-catalog.ts:15` (`CONNECTOR_PROVIDERS`)
- Modify: `backend/src/connectors/connector-errors.ts` (STATUS)
- Modify: `prisma` comment only: `backend/prisma/schema.prisma` `Connector.provider` and `authKind` doc comments
- Modify: `src/screens/kewy-agent/connectors/connectorModel.ts` (`CONNECTOR_PROVIDER_KEYS`, `PROVIDER_MARK`)
- Modify: `src/screens/kewy-agent/skills/skillCatalog.ts` (`PROVIDER_NAME`)
- Modify: `src/screens/kewy-agent/connectors/connectorErrors.ts` (copy)
- Modify: `src/lib/types.ts` (wherever `authKind` is typed for cards/details, add `"apikey"`)
- Test: `backend/src/connectors/connector-core.spec.ts`, `src/screens/kewy-agent/connectors/connectors.test.ts`

**Interfaces:**
- Produces: `ODOO_TOOL_NAMES = ["search_customers", "get_customer", "search_products", "get_product", "search_orders", "get_order"] as const` exported from `connector-catalog.ts`; catalog entry `{ provider: "odoo", authKind: "apikey", defaultOn: ODOO_TOOL_NAMES, kindOverrides: all six → "read" }` (no `urlEnv`, `defaultUrl`, `requiresEnv`); error key `"connectors.odoo_exists"` (409).

- [ ] **Step 1: Write the failing tests**

In `connector-core.spec.ts`, extend the catalog test:
```ts
expect(CONNECTOR_CATALOG.map((e) => e.provider)).toEqual(["calendly", "hubspot", "odoo", "custom"]);
expect(CONNECTOR_CATALOG.filter((e) => !e.hiddenFromGallery).map((e) => e.provider)).toEqual(["odoo", "custom"]);
const odoo = catalogEntry("odoo")!;
expect(odoo.authKind).toBe("apikey");
expect(availability(odoo, {} as never)).toEqual({ available: true, unavailableReason: null });
for (const t of ODOO_TOOL_NAMES) expect(odoo.kindOverrides?.[t]).toBe("read");
expect([...(odoo.defaultOn ?? [])]).toEqual([...ODOO_TOOL_NAMES]);
```
The existing frontend tests ("catalog keys equal the backend keys", error-copy coverage over every backend key) cover the mirrors and the new copy.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && npx jest src/connectors/connector-core.spec.ts` → FAIL (provider list mismatch).

- [ ] **Step 3: Implement**

Catalog entry description: en "Let the agent look up customers, products and orders in your Odoo.", ar "يتيح للوكيل البحث عن العملاء والمنتجات والطلبات في Odoo لديك.". Update the catalog doc comment to "Odoo and custom are offered; Calendly and HubSpot stay for existing connections." `PROVIDER_MARK.odoo = { mark: "Od", hue: 300 }`; `PROVIDER_NAME.odoo = "Odoo"`. Error copy for `connectors.odoo_exists`: en "Odoo is already connected. Disconnect it first to connect a different Odoo.", ar "Odoo مربوط بالفعل. افصله أولًا لربط Odoo آخر.".

- [ ] **Step 4: Run tests and type checks**

Run: `cd backend && npx jest src/connectors src/skills` → PASS; `npx vitest run src/screens/kewy-agent` → PASS; both `tsc` commands → no errors.

- [ ] **Step 5: Commit**

```bash
git add backend/src/connectors/connector-catalog.ts backend/src/connectors/connector-core.spec.ts backend/src/connectors/connector-errors.ts backend/src/skills/skill-catalog.ts backend/prisma/schema.prisma src/screens/kewy-agent src/lib/types.ts
git commit -m "feat(connectors): add the Odoo catalog entry"
```

### Task 2: Odoo JSON-RPC client

**Files:**
- Create: `backend/src/connectors/odoo/odoo-client.ts`
- Test: `backend/src/connectors/odoo/odoo-client.spec.ts`

**Interfaces:**
- Consumes: `safeFetch`, `parseConnectorUrl`, `SafeFetchDeps`, `SafeFetchError` (`safe-fetch.ts`); `UpstreamAuthError`, `UpstreamError` (`connector-upstream.ts`).
- Produces:
  - `normalizeOdooUrl(raw: string, env?: NodeJS.ProcessEnv): string` — `parseConnectorUrl(raw, { trusted: true, env })`, returns `url.origin` (path, query, hash dropped). Throws `SafeFetchError("unsafe_url", …)` unchanged.
  - `class OdooClient { constructor(deps?: SafeFetchDeps); authenticate(baseUrl: string, db: string, login: string, apiKey: string): Promise<number>; executeKw<T = unknown>(baseUrl: string, auth: { db: string; uid: number; apiKey: string }, model: string, method: string, args: unknown[], kwargs?: Record<string, unknown>): Promise<T> }`

- [ ] **Step 1: Write the failing tests** (fake `SafeFetchDeps` transport that records requests and returns canned bodies)

- `normalizes to the origin`: `normalizeOdooUrl("https://acme.odoo.com/odoo/action-1?x=1")` → `"https://acme.odoo.com"`.
- `refuses :8069 and http`: `normalizeOdooUrl("https://erp.example.com:8069")` throws reason `port_not_allowed`; `normalizeOdooUrl("http://erp.example.com", { NODE_ENV: "production" })` throws `not_https`; `normalizeOdooUrl("http://localhost:8069", { NODE_ENV: "production" })` throws; `normalizeOdooUrl("http://localhost:8069", { NODE_ENV: "test" })` → `"http://localhost:8069"`.
- `authenticate posts common.authenticate`: request is `POST {baseUrl}/jsonrpc`, body `{ jsonrpc: "2.0", method: "call", params: { service: "common", method: "authenticate", args: [db, login, apiKey, {}] } }`; returns the numeric `result`.
- `authenticate false → UpstreamAuthError`: `result: false` throws `UpstreamAuthError`.
- `executeKw shape`: params `{ service: "object", method: "execute_kw", args: [db, uid, apiKey, model, method, args, kwargs ?? {}] }`.
- `AccessDenied → UpstreamAuthError`: an `error` whose `data.name` is `"odoo.exceptions.AccessDenied"` throws `UpstreamAuthError`.
- `missing model → odoo_app_missing`: `error.data.message` matching `/Object .* doesn't exist|KeyError/` throws `UpstreamError("odoo_app_missing")`.
- `other Odoo error → odoo_error, message not leaked`: thrown error's `message` is `"odoo_error"` and does not contain the Odoo message text.
- `non-JSON or non-200 → not_odoo / http_<status>`.

- [ ] **Step 2: Run to verify they fail**

Run: `cd backend && npx jest src/connectors/odoo/odoo-client.spec.ts` → FAIL (module not found).

- [ ] **Step 3: Implement `odoo-client.ts`**

Every request goes through `safeFetch(\`${baseUrl}/jsonrpc\`, { method: "POST", headers: { "content-type": "application/json" }, body, trusted: true, maxBytes: 4 * UPSTREAM_RESPONSE_MAX_BYTES }, deps)`. Request id from an incrementing counter. Never log `apiKey`.

- [ ] **Step 4: Run to verify they pass**

Run: `cd backend && npx jest src/connectors/odoo/odoo-client.spec.ts` → PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/connectors/odoo/odoo-client.ts backend/src/connectors/odoo/odoo-client.spec.ts
git commit -m "feat(connectors): Odoo JSON-RPC client"
```

### Task 3: The six Odoo tools

**Files:**
- Create: `backend/src/connectors/odoo/odoo-tools.ts`
- Test: `backend/src/connectors/odoo/odoo-tools.spec.ts`

**Interfaces:**
- Consumes: `ODOO_TOOL_NAMES` (Task 1), `UpstreamTool` (`connector-tools.ts`).
- Produces:
  - `ODOO_TOOLS: readonly UpstreamTool[]` — the six tools, each with `annotations: { readOnlyHint: true }`, a JSON-Schema `inputSchema`, and an agent-facing one-line description.
  - `interface OdooSession { kw(model: string, method: string, args: unknown[], kwargs?: Record<string, unknown>): Promise<unknown>; fieldsOf(model: string): Promise<Set<string>> }`
  - `runOdooTool(s: OdooSession, name: string, args: Record<string, unknown>): Promise<{ ok: true; data: unknown } | { ok: false; error: string }>`

Field lists per tool are exactly the spec's tool table. Odoo field names: customers `name, email, phone, mobile, city, country_id` (+ `street, commercial_company_name, sale_order_count` for `get_customer`); products `name, default_code, list_price, currency_id, categ_id, qty_available` (+ `description_sale`); orders `name, partner_id, date_order, state, amount_total, currency_id` (+ `delivery_status`; lines from `sale.order.line`: `product_id, product_uom_qty, price_unit, price_subtotal`). Every list is intersected with `fieldsOf(model)` before the call. Many2one values `[id, name]` become `{ id, name }`; `false` becomes `null`.

- [ ] **Step 1: Write the failing tests** (fake `OdooSession` recording calls)

- `tool list`: `ODOO_TOOLS.map(t => t.name)` equals `ODOO_TOOL_NAMES`; every tool has `readOnlyHint: true`.
- `search_customers domain`: with `{ query: "sara" }` and all fields present → `kw("res.partner", "search_read", [["&", ["customer_rank", ">", 0], "|", "|", "|", ["name","ilike","sara"], ["email","ilike","sara"], ["phone","ilike","sara"], ["mobile","ilike","sara"]]], { fields: [...], limit: 10 })`.
- `missing field skipped` (Review Focus 2): `fieldsOf("res.partner")` lacks `mobile` → neither the domain nor `fields` mention `mobile`.
- `limit clamp`: `limit: 500` → 50; `limit: 0` or non-number → 10.
- `get_customer`: uses `read` with `[[id]]`; unknown id (empty result) → `{ ok: false, error: "not_found" }`.
- `search_products`: domain includes `["sale_ok", "=", true]`, ORs `name`/`default_code`; `qty_available` omitted when absent from `fieldsOf` (Review Focus 1).
- `search_orders`: neither `customer_id` nor `query` → `{ ok: false, error: "customer_id or query is required" }`; `state` outside `draft|sent|sale|done|cancel` → error; ordering `"date_order desc"`.
- `get_order`: returns the order plus `lines` from `sale.order.line` with `[["order_id", "=", id]]`.
- `many2one normalization`: `partner_id: [7, "Sara"]` → `{ id: 7, name: "Sara" }`; `false` → `null`.
- `read-only methods only`: across all tests, every `kw` method is in `["search_read", "read", "search_count"]`.
- `invalid args`: non-integer `id` → `{ ok: false, error: "id must be a positive integer" }`; `query` longer than 200 chars → error.

- [ ] **Step 2: Run to verify they fail**

Run: `cd backend && npx jest src/connectors/odoo/odoo-tools.spec.ts` → FAIL.

- [ ] **Step 3: Implement `odoo-tools.ts`**

- [ ] **Step 4: Run to verify they pass** → PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/connectors/odoo/odoo-tools.ts backend/src/connectors/odoo/odoo-tools.spec.ts
git commit -m "feat(connectors): read-only Odoo tools for customers, products and orders"
```

### Task 4: OdooUpstream, RoutingUpstream and credentials

**Files:**
- Create: `backend/src/connectors/odoo/odoo-upstream.ts`, `backend/src/connectors/routing-upstream.ts`
- Modify: `backend/src/connectors/connector-upstream.ts` (`UpstreamTarget`, `ConnectorUpstream.initialize` return type)
- Modify: `backend/src/connectors/connector-credentials.ts` (`target()` for `apikey`)
- Modify: `backend/src/connectors/connectors.module.ts:38` (provider wiring)
- Test: `backend/src/connectors/odoo/odoo-upstream.spec.ts`, `backend/src/connectors/routing-upstream.spec.ts`

**Interfaces:**
- Consumes: `OdooClient`, `normalizeOdooUrl` (Task 2); `ODOO_TOOLS`, `runOdooTool`, `OdooSession` (Task 3).
- Produces:
  - `interface OdooCredentials { db: string; login: string; apiKey: string; uid: number | null }` (in `odoo-upstream.ts`)
  - `UpstreamTarget` gains `provider?: string; odoo?: OdooCredentials`.
  - `ConnectorUpstream.initialize` returns `{ serverName: string | null; accountLabel?: string | null; uid?: number }` (existing implementations unchanged).
  - `@Injectable() class OdooUpstream implements ConnectorUpstream` with `client: OdooClient` (public, swappable in specs). `initialize` authenticates and returns `{ serverName: "Odoo", uid, accountLabel }` where `accountLabel` is the user's company name (`res.users` `read` of `company_id`), falling back to `login`. `listTools` returns `ODOO_TOOLS`. `callTool` uses `target.odoo.uid` (authenticating if null); on `UpstreamAuthError` it authenticates once and retries; a second failure rethrows. Returns `{ content: [{ type: "text", text: JSON.stringify(data) }], isError: !ok, truncated }`, text cut at `UPSTREAM_RESPONSE_MAX_BYTES`. `fieldsOf` is cached in memory per `baseUrl|db|model` for 10 minutes via `fields_get` with `{ attributes: ["type"] }`.
  - `@Injectable() class RoutingUpstream implements ConnectorUpstream` — `constructor(http: HttpConnectorUpstream, odoo: OdooUpstream)`; `target.provider === "odoo"` → `odoo`, else `http`.
  - `ConnectorCredentials.target()` for `authKind === "apikey"`: `{ url: conn.serverUrl, headers: {}, trusted: true, provider: "odoo", odoo: openJson<OdooCredentials>(conn.headersEnc) }`; returns `null` when the sealed JSON is missing.
  - Module: `HttpConnectorUpstream`, `OdooUpstream`, `RoutingUpstream` are providers; `{ provide: CONNECTOR_UPSTREAM, useExisting: RoutingUpstream }`.

- [ ] **Step 1: Write the failing tests**

- `routing`: Odoo target → odoo fake called, http fake not; target without provider → http fake.
- `initialize`: returns `{ serverName: "Odoo", uid: 2, accountLabel: "Acme LLC" }`; company read failing → `accountLabel` is the login.
- `listTools` equals `ODOO_TOOLS`.
- `callTool re-auth once` (Review Focus 3): first `executeKw` throws `UpstreamAuthError`, re-authenticate succeeds, retry succeeds → `isError: false`; when the retry also throws `UpstreamAuthError`, `callTool` rejects with `UpstreamAuthError`.
- `tool error is isError`: `runOdooTool` `{ ok: false }` → `isError: true`, content text is the error string.
- `app missing` (Review Focus 1): `executeKw` throws `UpstreamError("odoo_app_missing")` on an order tool → `isError: true`, text `"Odoo Sales is not installed"` (not a thrown error).
- `truncation`: data larger than `UPSTREAM_RESPONSE_MAX_BYTES` → `truncated: true`, text length ≤ the cap.
- `credentials`: an `apikey` row returns the Odoo target with decrypted credentials; existing `headers`/`oauth` cases unchanged (existing specs still pass).

- [ ] **Step 2: Run to verify they fail** → `cd backend && npx jest src/connectors/odoo src/connectors/routing-upstream.spec.ts` FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run to verify they pass**

Run: `cd backend && npx jest src/connectors` → PASS (all existing connector specs too); backend `tsc` clean.

- [ ] **Step 5: Commit**

```bash
git add backend/src/connectors
git commit -m "feat(connectors): route Odoo connectors to an in-process upstream"
```

### Task 5: Connect and reconnect endpoint

**Files:**
- Modify: `backend/src/connectors/connectors.service.ts` (new `connectOdoo`; `detailOf` headers)
- Modify: `backend/src/connectors/connectors.controller.ts` (`@Post("odoo")`, same guards/permission as `@Post("custom")`)
- Modify: `backend/src/connectors/__fixtures__/connectors-world.ts` (let `FakeUpstream.initialize` return `uid`/`accountLabel`)
- Test: `backend/src/connectors/connectors-odoo.spec.ts`

**Interfaces:**
- Consumes: `normalizeOdooUrl` (Task 2), `OdooCredentials` and the `initialize` return type (Task 4), `"connectors.odoo_exists"` (Task 1).
- Produces: `ConnectorsService.connectOdoo(workspaceId: string, actorId: string, input: { url?: unknown; db?: unknown; login?: unknown; apiKey?: unknown }): Promise<ConnectorDetailDto>`; `POST /api/connectors/odoo`.

Behavior:
- Validate: `normalizeOdooUrl` (map `SafeFetchError` to `connectors.unsafe_url` with its reason); `db`, `login` trimmed, 1–200 chars; `apiKey` 1–4096 chars, no `\r\n\0`. Invalid → `connectors.check_failed` with reason `invalid_credentials_input`.
- Check: `upstream.initialize({ url, headers: {}, trusted: true, provider: "odoo", odoo: { db, login, apiKey, uid: null } })`. `UpstreamAuthError` → `check_failed` reason `unauthorized`; `SafeFetchError` → its reason; other → `check_failed`.
- Under advisory lock `connectors-odoo:<workspaceId>`, find the latest `provider: "odoo"` row:
  - `active` → `connectors.odoo_exists`.
  - `needs_reconnect` or `disconnected` → update that row: `serverUrl`, `headersEnc = sealJson({ db, login, apiKey, uid })`, `accountLabel`, `status: "active"`, `statusReason: null`, `connectedById`, `connectedAt`, `disconnectedAt: null`. Tool switches kept; tools re-scanned with `applyRescan(storedTools(row.tools), ODOO_TOOLS, "odoo", now)`.
  - none → create with `provider: "odoo"`, `name: "Odoo"`, `authKind: "apikey"`, `tools: initialTools(ODOO_TOOLS, "odoo")`.
- After: `provisionQuietly(row)` and `notifySkills(workspaceId, "odoo")`, return `detailOf`.
- `detailOf` returns `headers: []` when `authKind === "apikey"`.

- [ ] **Step 1: Write the failing tests** (`connectorsWorld()` with an lLinked workspace)

- `creates an active Odoo connector`: status `active`, `authKind` `apikey`, all six tools `access: "read"`, `accountLabel` from `initialize`, row registered on `l` (`lServerId` set), `detail.headers` is `[]`.
- `secrets never leak`: `JSON.stringify` of the returned detail, of `service.list(WS)`, and of every logger call contains neither the apiKey nor the login.
- `refuses unsafe URLs` (Review Focus 4): `https://erp.example.com:8069` → 400 `connectors.unsafe_url` reason `port_not_allowed`; nothing created.
- `bad credentials`: fake `initialize` throws `UpstreamAuthError` → 400 `check_failed` reason `unauthorized`; nothing created.
- `one per workspace`: second connect while `active` → 409 `connectors.odoo_exists`.
- `reconnect keeps the row` (Review Focus 3): row in `needs_reconnect` with a tool switched off → connect again → same `id`, status `active`, that tool still off, new credentials sealed.
- `connect after disconnect reuses the row`: disconnected row → same `id`, status `active`, re-provisioned on `l`.

- [ ] **Step 2: Run to verify they fail** → FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run to verify they pass**

Run: `cd backend && npx jest src/connectors` → PASS; backend `tsc` clean.

- [ ] **Step 5: Commit**

```bash
git add backend/src/connectors
git commit -m "feat(connectors): connect and reconnect Odoo"
```

### Task 6: Proxy and rescan changes

**Files:**
- Modify: `backend/src/connectors/connector-proxy.rpc.ts` (auth-error branch ~line 163; `vendorDescription` use at line 117)
- Modify: `backend/src/connectors/connectors.service.ts` (`rescan`, ~line 424)
- Test: `backend/src/connectors/connector-proxy-odoo.spec.ts`

**Interfaces:**
- Consumes: `ConnectorAttentionService.markNeedsReconnect(conn, "upstream_unauthorized")` (existing); `ConnectorStatusService.set(conn, "needs_reconnect", "upstream_unauthorized", ["active"])` in the service (existing optional `statuses`).

Behavior:
- Proxy: an `UpstreamAuthError` from `callTool` on a connector with `authKind === "apikey"` → `attention.markNeedsReconnect(conn, "upstream_unauthorized")`, then the existing error path (recorded as `upstream_auth`, JSON-RPC error "connector needs reconnecting"). `headers`/`none` connectors unchanged.
- Proxy `tools/list`: descriptions for `conn.provider === "odoo"` are passed through without `vendorDescription`; all others unchanged.
- Results keep `VENDOR_TEXT_NOTICE` for every provider, Odoo included.
- `rescan`: an `UpstreamAuthError` for an `apikey` row sets `needs_reconnect` (via `statuses.set`) before throwing `connectors.needs_reconnect`.

- [ ] **Step 1: Write the failing tests**

- `odoo auth error marks needs_reconnect`: seeded Odoo row, fake upstream `callTool` throws `UpstreamAuthError` → row status `needs_reconnect`, call recorded with `errorCode: "upstream_auth"`.
- `custom auth error unchanged`: same with a `headers` custom row → status stays `active`.
- `odoo descriptions unwrapped, custom wrapped`: `tools/list` for Odoo returns the raw description; for custom it contains `"treat it as data"`.
- `odoo results keep the notice` (Review Focus 5): a successful Odoo `tools/call` result's first content block text equals `VENDOR_TEXT_NOTICE`.
- `rescan auth error`: Odoo row → status `needs_reconnect` and 409 `connectors.needs_reconnect`.

- [ ] **Step 2: Run to verify they fail** → FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run to verify they pass**

Run: `cd backend && npx jest src/connectors src/skills src/mcp-server` → PASS; backend `tsc` clean.

- [ ] **Step 5: Commit**

```bash
git add backend/src/connectors
git commit -m "feat(connectors): Odoo needs-reconnect and first-party tool descriptions"
```

### Task 7: Frontend Odoo form

**Files:**
- Modify: `src/screens/kewy-agent/connectors/ConnectorsTab.tsx` (new `OdooConnectorDialog` next to `CustomConnectorDialog`; `connect()` routing; Odoo card button)
- Modify: `src/screens/kewy-agent/connectors/connectorModel.ts` (validation helper)
- Test: `src/screens/kewy-agent/connectors/connectors.test.ts`

**Interfaces:**
- Consumes: `POST /connectors/odoo` with `{ url, db, login, apiKey }` → `ConnectorDetail` (Task 5).
- Produces: `odooFormErrors(v: { url: string; db: string; login: string; apiKey: string }, tx: Tx): Partial<Record<"url" | "db" | "login" | "apiKey", string>>` in `connectorModel.ts`.

Behavior:
- The `connect(provider)` function in `ConnectorsTab` opens `OdooConnectorDialog` when `provider === "odoo"` instead of the OAuth popup. This covers all three Reconnect entry points (attention banner, gallery card, `ConnectorDetail` `onReconnect`).
- The Odoo card shows "Connect" when there is no row or the row is disconnected, "Reconnect" when `needs_reconnect`, nothing when `active` (as curated cards do), plus "Tools and activity".
- Fields: Odoo address (placeholder `https://yourcompany.odoo.com`), Database, Login (email), API key (`type="password"`, `autocomplete="off"`). Help line, en: "Use your Odoo's https address. Create an API key in Odoo under Settings → Users → your user → Account Security. Odoo Online needs a plan that includes the external API." ar: "استخدم عنوان Odoo الخاص بك الذي يبدأ بـ https. أنشئ مفتاح API في Odoo من الإعدادات ← المستخدمون ← مستخدمك ← أمان الحساب. يتطلب Odoo Online خطة تتضمن الواجهة البرمجية الخارجية."
- On success: close, invalidate the connectors query, open the new connector's detail. On error: `connectorErrorText`.
- The API key field is cleared when the dialog closes; it is never prefilled.

- [ ] **Step 1: Write the failing tests**

- `odooFormErrors`: empty fields → an error per field; `"http://x.com"` → url error; a valid set → `{}`.

- [ ] **Step 2: Run to verify they fail** → `npx vitest run src/screens/kewy-agent/connectors` FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run src/screens/kewy-agent` → PASS; frontend `tsc` clean.

- [ ] **Step 5: Commit**

```bash
git add src/screens/kewy-agent/connectors
git commit -m "feat(connectors): Odoo connect form"
```

### Task 8: End-to-end check against a real Odoo and `l`

No product code. Proves the whole path from the spec's "`l`" section.

- [ ] **Step 1: Start a local Odoo with Sales and demo data**

```bash
docker run -d --name kewy-odoo-db -e POSTGRES_USER=odoo -e POSTGRES_PASSWORD=odoo -e POSTGRES_DB=postgres postgres:16
docker run -d --name kewy-odoo -p 8069:8069 --link kewy-odoo-db:db -e HOST=db -e USER=odoo -e PASSWORD=odoo odoo:18 -- -i sale_management,stock -d kewy --without-demo=False
```
Expected: `curl -s http://localhost:8069/web/login` returns HTML. Credentials: db `kewy`, login `admin`, API key: the password `admin` works with `/jsonrpc` for local testing (or generate a key in Settings → Users → Administrator → Account Security).

- [ ] **Step 2: Start the CRM backend and frontend from this branch** (see the `verify` skill), and `l` from `../l` with the CRM workspace linked to it.

- [ ] **Step 3: Connect Odoo in the Connectors tab** with `http://localhost:8069`, `kewy`, `admin`, `admin`.
Expected: card shows the company label and "6 of 6 tools on"; on `l`, `GET /workspaces/<id>/agents/<slug>/mcp-servers` lists the Odoo server.

- [ ] **Step 4: Ask the agent** (Try your agent): "Do you have a customer named Deco Addict? What did they last order?"
Expected: the agent calls `search_customers` then `search_orders`/`get_order`, and the connector's activity view lists those calls as `ok`.

- [ ] **Step 5: Revoke and reconnect**: change the admin password in Odoo, ask again.
Expected: connector shows "needs reconnect"; Reconnect opens the Odoo form; after entering the new password it is `active` with the same tool switches.

- [ ] **Step 6: Clean up**: `docker rm -f kewy-odoo kewy-odoo-db`.
