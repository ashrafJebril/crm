import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { useFetch } from "@/api/useFetch";
import { usePermissions } from "@/auth/usePermissions";
import { Badge } from "@/components/Badge";
import { Modal } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import type { ConnectorCard, ConnectorDetail as Detail, ConnectorSummary } from "@/lib/types";
import type { Tx } from "@/lib/tx";
import {
  CONNECTORS_TAB_HREF,
  OAUTH_CHANNEL,
  PROVIDER_MARK,
  acceptOAuthBroadcast,
  allowAuthorizeUrl,
  attentionLines,
  cardKind,
  canConnectProvider,
  cardKindText,
  clearPending,
  confirmedConnected,
  newOAuthNonce,
  num,
  oauthBroadcast,
  odooFormErrors,
  withOdooScheme,
  oauthReasonText,
  oauthResultFromHash,
  readPending,
  savePending,
  statusText,
  type OAuthResult,
  type OdooField,
} from "./connectorModel";
import { connectorErrorText } from "./connectorErrors";
import { ConnectorDetail } from "./ConnectorDetail";

const MONO = { fontFamily: "var(--mono)", fontSize: 12 } as const;

function hashParam(name: string): string | null {
  return new URLSearchParams(window.location.hash.split("?")[1] ?? "").get(name);
}

/** Drops the OAuth/deep-link params from the hash, keeping the tab. */
function clearHashParams(keys: string[]) {
  const [route, query] = window.location.hash.split("?");
  const params = new URLSearchParams(query ?? "");
  for (const k of keys) params.delete(k);
  const next = params.toString() ? `${route}?${params}` : route;
  if (window.location.hash !== next) window.history.replaceState(null, "", next || "#");
}

/**
 * SP-23 Connectors tab (connectors.view): the gallery of curated providers
 * and custom connectors, the needs-reconnect banner, OAuth connect in a
 * `noopener` popup whose result comes back over a same-origin
 * BroadcastChannel with this tab's nonce (review M2; a full-page redirect is
 * always offered), "Add custom connector" (connectors.manage),
 * the detail sheet (`#/agent?tab=connectors&connector=<id>`), and the legacy
 * direct MCP servers under Advanced (ruling 9).
 */
export function ConnectorsTab({ tx, lang, advanced }: { tx: Tx; lang: "en" | "ar"; advanced?: React.ReactNode }) {
  const { can } = usePermissions();
  const { toast } = useToast();
  const q = useFetch<{ cards: ConnectorCard[]; attention: ConnectorSummary[] }>("/connectors");
  const [open, setOpen] = useState<string | null>(() => hashParam("connector"));
  const [waiting, setWaiting] = useState<{ url: string; nonce: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [addingOdoo, setAddingOdoo] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  /** This tab's own nonce (the popup's relay page shares localStorage and may clear it). */
  const pendingNonce = useRef<string | null>(readPending()?.nonce ?? null);

  /** Review M1: "Connected" only once the refetched list shows the connector active. */
  const report = async (r: OAuthResult) => {
    clearPending();
    setWaiting(null);
    let cards: ConnectorCard[] = [];
    try {
      cards = (await api.get<{ cards: ConnectorCard[] }>("/connectors")).cards ?? [];
    } catch {
      cards = [];
    }
    void q.refetch();
    if (r.connected) {
      if (confirmedConnected(r, cards)) {
        toast(tx("Connected.", "تم الربط."), "success");
        setOpen(r.connectorId);
      }
      return; // unconfirmed: neutral (the list shows the real state)
    }
    toast(oauthReasonText(r.reason, tx), "error");
  };

  // The popup relays its result on the same-origin channel with our nonce.
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(OAUTH_CHANNEL);
    ch.onmessage = (ev: MessageEvent) => {
      const r = acceptOAuthBroadcast(ev.data, pendingNonce.current);
      if (r) {
        pendingNonce.current = null;
        void report(r);
      }
    };
    return () => ch.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A page loading with the callback's result in its hash is either the
  // popup (relay and close) or this tab back from the full-page redirect.
  useEffect(() => {
    const r = oauthResultFromHash(window.location.hash);
    if (!r) return;
    clearHashParams(["connected", "reason", "connector"]);
    const pending = readPending();
    if (pending?.mode === "popup" && typeof BroadcastChannel !== "undefined") {
      const ch = new BroadcastChannel(OAUTH_CHANNEL);
      ch.postMessage(oauthBroadcast(r, pending.nonce));
      ch.close();
      window.close();
      // Not closable (opened some other way): show the result here too,
      // after the opener tab had its chance to read the shared nonce.
      window.setTimeout(() => {
        if (!window.closed) void report(r);
      }, 500);
      return;
    }
    void report(r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = async (provider: string) => {
    setWaiting(null);
    if (provider === "odoo") {
      setAddingOdoo(true);
      return;
    }
    try {
      const { authorizeUrl } = await api.get<{ authorizeUrl: string }>(`/connectors/oauth/start?provider=${encodeURIComponent(provider)}`);
      if (!allowAuthorizeUrl(authorizeUrl, import.meta.env.DEV)) throw new Error("bad authorize url");
      const nonce = newOAuthNonce();
      pendingNonce.current = nonce;
      savePending({ nonce, mode: "popup", at: Date.now() });
      // noopener: the vendor's pages can never reach this tab (window.open
      // then returns null, so a blocked popup cannot be detected: the
      // "Continue in this tab" link is always offered).
      window.open(authorizeUrl, "_blank", "noopener,noreferrer,width=560,height=720");
      setWaiting({ url: authorizeUrl, nonce });
    } catch (e) {
      toast(connectorErrorText(e, tx), "error");
    }
  };

  const continueHere = () => {
    if (!waiting) return;
    savePending({ nonce: waiting.nonce, mode: "redirect", at: Date.now() });
    window.location.assign(waiting.url);
  };

  const closeDetail = () => {
    setOpen(null);
    clearHashParams(["connector"]);
  };

  const cards = q.data?.cards ?? [];
  const attention = attentionLines(q.data?.attention ?? [], tx);

  return (
    <div style={{ display: "grid", gap: 14, alignContent: "start" }}>
      <div style={{ fontSize: 12.5, color: "var(--ink-2)", maxWidth: 680 }}>
        {tx(
          "Connect the apps your agent can use. You choose which tools it may use, and whether it may change anything.",
          "اربط التطبيقات التي يستطيع وكيلك استخدامها. أنت تختار الأدوات التي يستخدمها، وما إذا كان يستطيع تعديل أي شيء.",
        )}
      </div>

      {attention.map((a) => (
        <div key={a.id} role="alert" style={{ display: "flex", alignItems: "center", gap: 8, padding: 10, borderRadius: 10, border: "1px solid var(--bad)", fontSize: 12.5 }}>
          <span style={{ flex: 1 }}>{a.text}</span>
          {canConnectProvider(a.provider, can) && a.provider !== "custom" && (
            <button type="button" className="btn sm primary" onClick={() => void connect(a.provider)}>
              {tx("Reconnect", "إعادة الربط")}
            </button>
          )}
          <button type="button" className="btn sm ghost" onClick={() => setOpen(a.id)}>
            {tx("Details", "التفاصيل")}
          </button>
        </div>
      ))}

      {waiting && (
        <div role="status" style={{ fontSize: 12.5, padding: 10, borderRadius: 10, background: "var(--bg-2)", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ flex: 1 }}>
            {tx("Finish signing in in the new window. No window opened?", "أكمل تسجيل الدخول في النافذة الجديدة. لم تُفتح نافذة؟")}
          </span>
          <button type="button" className="btn sm primary" onClick={continueHere}>
            {tx("Continue in this tab", "المتابعة في هذا التبويب")}
          </button>
          <button type="button" className="btn sm ghost" onClick={() => setWaiting(null)}>
            {tx("Dismiss", "إغلاق")}
          </button>
        </div>
      )}

      {q.error && <div role="alert" style={{ fontSize: 12.5, color: "var(--bad)" }}>{q.error}</div>}

      {q.loading && !q.data ? (
        <div className="muted" style={{ fontSize: 12 }}>
          {tx("Loading…", "جارٍ التحميل…")}
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 12 }}>
          {cards.map((c) => {
            const kind = cardKind(c);
            const mark = PROVIDER_MARK[c.provider] ?? { mark: "?", hue: 0 };
            const curatedRow = c.provider !== "custom" ? c.connectors[0] : undefined;
            const unavailable = cardKindText(kind, tx);
            return (
              <div key={c.provider} className="card" style={{ padding: 14, display: "grid", gap: 8, alignContent: "start", opacity: kind === "coming_soon" ? 0.7 : 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span
                    aria-hidden="true"
                    style={{ width: 30, height: 30, borderRadius: 8, display: "grid", placeItems: "center", fontWeight: 700, fontSize: 12, background: `oklch(0.9 0.05 ${mark.hue})`, color: `oklch(0.35 0.12 ${mark.hue})` }}
                  >
                    {mark.mark}
                  </span>
                  <div style={{ fontSize: 13.5, fontWeight: 600, flex: 1 }}>{tx(c.name.en, c.name.ar)}</div>
                  {unavailable && <Badge kind="">{unavailable}</Badge>}
                  {curatedRow && <Badge kind={statusText(curatedRow.status, tx).tone}>{statusText(curatedRow.status, tx).text}</Badge>}
                </div>
                <div style={{ fontSize: 12.5, color: "var(--ink-2)" }}>{tx(c.description.en, c.description.ar)}</div>

                {c.provider === "custom"
                  ? c.connectors.map((s) => (
                      <button key={s.id} type="button" className="btn sm ghost" style={{ justifyContent: "space-between", display: "flex", gap: 6 }} onClick={() => setOpen(s.id)}>
                        <span dir="auto">{s.name}</span>
                        <Badge kind={statusText(s.status, tx).tone}>{statusText(s.status, tx).text}</Badge>
                      </button>
                    ))
                  : curatedRow && (
                      <div style={{ fontSize: 11.5, color: "var(--ink-3)" }}>
                        {curatedRow.accountLabel && <bdi dir="auto">{curatedRow.accountLabel} · </bdi>}
                        {tx(`${num(curatedRow.toolCounts.on)} of ${num(curatedRow.toolCounts.total)} tools on`, `${num(curatedRow.toolCounts.on)} من ${num(curatedRow.toolCounts.total)} أدوات مفعّلة`)}
                        {" · "}
                        {tx(`${num(curatedRow.calls7d)} calls in 7 days`, `${num(curatedRow.calls7d)} استدعاء خلال 7 أيام`)}
                      </div>
                    )}

                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {kind === "available" && c.provider !== "custom" && canConnectProvider(c.provider, can) && (!curatedRow || curatedRow.status !== "active") && (
                    <button type="button" className="btn sm primary" onClick={() => void connect(c.provider)}>
                      {curatedRow?.status === "needs_reconnect" ? tx("Reconnect", "إعادة الربط") : tx("Connect", "ربط")}
                    </button>
                  )}
                  {curatedRow && (
                    <button type="button" className="btn sm ghost" onClick={() => setOpen(curatedRow.id)}>
                      {tx("Tools and activity", "الأدوات والنشاط")}
                    </button>
                  )}
                  {c.provider === "custom" && kind === "available" && can("connectors.manage") && (
                    <button type="button" className="btn sm primary" onClick={() => setAdding(true)}>
                      {tx("Add custom connector", "إضافة موصل مخصص")}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {advanced && (
        <div style={{ marginTop: 8 }}>
          <button type="button" className="btn sm ghost" aria-expanded={showAdvanced} onClick={() => setShowAdvanced((v) => !v)}>
            <span aria-hidden="true" style={{ display: "inline-block", transform: showAdvanced ? "none" : lang === "ar" ? "scaleX(-1)" : "none" }}>
              {showAdvanced ? "▾" : "▸"}
            </span>{" "}
            {tx("Advanced", "متقدم")}
          </button>
          {showAdvanced && (
            <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>{tx("Direct MCP servers (legacy)", "خوادم MCP المباشرة (قديمة)")}</div>
              <div className="muted" style={{ fontSize: 12 }}>
                {tx(
                  "These servers talk to the agent directly: they bypass tool switches and recent activity. Prefer connectors.",
                  "تتواصل هذه الخوادم مع الوكيل مباشرة: فهي تتجاوز مفاتيح الأدوات والنشاط الأخير. يُفضّل استخدام الموصلات.",
                )}
              </div>
              {advanced}
            </div>
          )}
        </div>
      )}

      {open && (
        <ConnectorDetail
          id={open}
          tx={tx}
          lang={lang}
          onClose={closeDetail}
          onChanged={() => void q.refetch()}
          onReconnect={(p) => void connect(p)}
        />
      )}
      {addingOdoo && (
        <OdooConnectorDialog
          tx={tx}
          lang={lang}
          onClose={() => setAddingOdoo(false)}
          onCreated={(d) => {
            setAddingOdoo(false);
            void q.refetch();
            setOpen(d.id);
          }}
        />
      )}
      {adding && (
        <CustomConnectorDialog
          tx={tx}
          lang={lang}
          onClose={() => setAdding(false)}
          onCreated={(d) => {
            setAdding(false);
            void q.refetch();
            setOpen(d.id);
          }}
        />
      )}
    </div>
  );
}

export { CONNECTORS_TAB_HREF };

function CustomConnectorDialog({
  tx,
  lang,
  onClose,
  onCreated,
}: {
  tx: Tx;
  lang: "en" | "ar";
  onClose: () => void;
  onCreated: (d: Detail) => void;
}) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [headers, setHeaders] = useState<{ name: string; value: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = name.trim().length > 0 && name.trim().length <= 60 && /^https:\/\//i.test(url.trim()) && headers.every((h) => h.name.trim() && h.value);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const d = await api.post<Detail>("/connectors/custom", {
        name: name.trim(),
        url: url.trim(),
        ...(headers.length ? { headers: headers.map((h) => ({ name: h.name.trim(), value: h.value })) } : {}),
      });
      onCreated(d);
    } catch (e) {
      setError(connectorErrorText(e, tx));
    } finally {
      setBusy(false);
    }
  };

  const input = { width: "100%", height: 36, padding: "0 10px", borderRadius: 8, border: "1px solid var(--line)", background: "var(--bg-2)", color: "var(--ink)" } as const;

  return (
    <Modal onClose={onClose} width={560} label={tx("Add custom connector", "إضافة موصل مخصص")}>
      <div dir={lang === "ar" ? "rtl" : "ltr"} style={{ display: "grid", gap: 12 }}>
        <div style={{ fontSize: 15, fontWeight: 600 }}>{tx("Custom connector", "موصل مخصص")}</div>
        <div className="muted" style={{ fontSize: 12 }}>
          {tx(
            "Any HTTPS MCP server. We check it now; every tool starts switched off, and its tools are treated as making changes until you mark them read-only.",
            "أي خادم MCP عبر HTTPS. نفحصه الآن؛ تبدأ كل الأدوات متوقفة، وتُعامل أدواته كأنها تُجري تغييرات حتى تسمها للقراءة فقط.",
          )}
        </div>
        <label style={{ display: "grid", gap: 4, fontSize: 12.5 }}>
          {tx("Name", "الاسم")}
          <input dir="auto" style={input} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label style={{ display: "grid", gap: 4, fontSize: 12.5 }}>
          {tx("Server URL", "رابط الخادم")}
          <input dir="ltr" style={{ ...input, ...MONO }} placeholder="https://" maxLength={2048} value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <div style={{ display: "grid", gap: 6 }}>
          <div style={{ fontSize: 12.5 }}>{tx("Secret headers (optional)", "ترويسات سرية (اختياري)")}</div>
          {headers.map((h, i) => (
            <div key={i} style={{ display: "flex", gap: 6 }}>
              <input
                dir="ltr"
                aria-label={tx("Header name", "اسم الترويسة")}
                placeholder="Authorization"
                style={{ ...input, ...MONO, flex: 1 }}
                maxLength={100}
                value={h.name}
                onChange={(e) => setHeaders((hs) => hs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
              />
              <input
                dir="ltr"
                type="password"
                autoComplete="off"
                aria-label={tx("Header value", "قيمة الترويسة")}
                style={{ ...input, ...MONO, flex: 2 }}
                maxLength={4096}
                value={h.value}
                onChange={(e) => setHeaders((hs) => hs.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
              />
              <button type="button" className="btn sm ghost" aria-label={tx("Remove header", "حذف الترويسة")} onClick={() => setHeaders((hs) => hs.filter((_, j) => j !== i))}>
                ×
              </button>
            </div>
          ))}
          {headers.length < 10 && (
            <button type="button" className="btn sm ghost" style={{ justifySelf: "start" }} onClick={() => setHeaders((hs) => [...hs, { name: "", value: "" }])}>
              {tx("Add header", "إضافة ترويسة")}
            </button>
          )}
          <div className="muted" style={{ fontSize: 11.5 }}>
            {tx("Header values are stored encrypted and never shown again.", "تُخزّن قيم الترويسات مشفرة ولا تُعرض مرة أخرى.")}
          </div>
        </div>
        {error && <div role="alert" style={{ fontSize: 12, color: "var(--bad)" }}>{error}</div>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn ghost" onClick={onClose}>
            {tx("Cancel", "إلغاء")}
          </button>
          <button type="button" className="btn primary" disabled={!valid || busy} onClick={() => void submit()}>
            {busy ? tx("Checking…", "جارٍ الفحص…") : tx("Check and add", "فحص وإضافة")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function OdooConnectorDialog({
  tx,
  lang,
  onClose,
  onCreated,
}: {
  tx: Tx;
  lang: "en" | "ar";
  onClose: () => void;
  onCreated: (d: Detail) => void;
}) {
  const [url, setUrl] = useState("");
  const [db, setDb] = useState("");
  const [login, setLogin] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState<Partial<Record<OdooField, boolean>>>({});
  const [attempted, setAttempted] = useState(false);
  const errs = odooFormErrors({ url, db, login, apiKey }, tx, { dev: import.meta.env.DEV });
  const valid = Object.keys(errs).length === 0;
  const shown = (f: OdooField) => ((attempted || touched[f]) && errs[f]) || null;

  // The key never outlives the dialog's use.
  const close = () => {
    setApiKey("");
    onClose();
  };

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setAttempted(true);
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const d = await api.post<Detail>("/connectors/odoo", { url: withOdooScheme(url), db: db.trim(), login: login.trim(), apiKey });
      setApiKey("");
      onCreated(d);
    } catch (e) {
      setError(connectorErrorText(e, tx, { provider: "odoo" }));
    } finally {
      setBusy(false);
    }
  };

  const input = { width: "100%", height: 36, padding: "0 10px", borderRadius: 8, border: "1px solid var(--line)", background: "var(--bg-2)", color: "var(--ink)" } as const;
  const field = (f: OdooField, label: string, el: (a: { "aria-invalid": boolean; "aria-describedby"?: string; onBlur: () => void }) => React.ReactNode) => {
    const msg = shown(f);
    const id = `odoo-${f}-error`;
    return (
      <label style={{ display: "grid", gap: 4, fontSize: 12.5 }}>
        {label}
        {el({ "aria-invalid": !!msg, "aria-describedby": msg ? id : undefined, onBlur: () => setTouched((t) => ({ ...t, [f]: true })) })}
        {msg && (
          <span id={id} style={{ fontSize: 11.5, color: "var(--bad)" }}>
            {msg}
          </span>
        )}
      </label>
    );
  };

  return (
    <Modal onClose={close} width={560} label={tx("Connect Odoo", "ربط أودو")}>
      <form dir={lang === "ar" ? "rtl" : "ltr"} style={{ display: "grid", gap: 12 }} noValidate onSubmit={(ev) => void submit(ev)}>
        <div style={{ fontSize: 15, fontWeight: 600 }}>{tx("Connect Odoo", "ربط أودو")}</div>
        <div className="muted" style={{ fontSize: 12 }}>
          {tx(
            "Use your Odoo's https address. Create an API key in Odoo under Settings → Users → your user → Account Security. Odoo Online needs a plan that includes the external API.",
            "استخدم عنوان Odoo الخاص بك الذي يبدأ بـ https. أنشئ مفتاح API في Odoo من الإعدادات ← المستخدمون ← مستخدمك ← أمان الحساب. يتطلب Odoo Online خطة تتضمن الواجهة البرمجية الخارجية.",
          )}
        </div>
        {field("url", tx("Odoo address", "عنوان Odoo"), (a) => (
          <input {...a} dir="ltr" style={{ ...input, ...MONO }} placeholder="https://yourcompany.odoo.com" maxLength={2048} value={url} onChange={(e) => setUrl(e.target.value)} />
        ))}
        {field("db", tx("Database", "قاعدة البيانات"), (a) => (
          <input {...a} dir="ltr" style={{ ...input, ...MONO }} maxLength={200} value={db} onChange={(e) => setDb(e.target.value)} />
        ))}
        {field("login", tx("Login (email)", "اسم الدخول (البريد الإلكتروني)"), (a) => (
          <input {...a} dir="ltr" style={{ ...input, ...MONO }} autoComplete="off" maxLength={200} value={login} onChange={(e) => setLogin(e.target.value)} />
        ))}
        {field("apiKey", tx("API key", "مفتاح API"), (a) => (
          <input {...a} dir="ltr" type="password" autoComplete="off" style={{ ...input, ...MONO }} maxLength={4096} value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
        ))}
        <div className="muted" style={{ fontSize: 11.5 }}>
          {tx("The API key is stored encrypted and never shown again.", "يُخزّن مفتاح API مشفرًا ولا يُعرض مرة أخرى.")}
        </div>
        {error && <div role="alert" style={{ fontSize: 12, color: "var(--bad)" }}>{error}</div>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn ghost" onClick={close}>
            {tx("Cancel", "إلغاء")}
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? tx("Checking…", "جارٍ الفحص…") : tx("Check and connect", "فحص وربط")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
