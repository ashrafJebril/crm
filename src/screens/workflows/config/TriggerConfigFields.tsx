import type { Tx } from "@/lib/tx";
import { API_BASE } from "@/api/client";
import { IconX } from "@/icons";
import { STANDARD_CONTACT_FIELDS, type PayloadCondition, type WorkflowTriggerType } from "../types";
import { CONTACT_FIELD_LABEL, type WorkflowVariable } from "../stepMeta";
import { PayloadConditionsEditor } from "./ConditionEditor";
import { useClosingCategories, useCustomFieldDefs, useLifecycleStages } from "./dataSources";

type Cfg = Record<string, unknown>;
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const toList = (s: string) =>
  s
    .split(/[,،]/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Toggle chips for a fixed set of options (empty selection = all). */
function ChipSet({
  label,
  options,
  value,
  onChange,
  allLabel,
}: {
  label: string;
  options: Array<{ value: string; label: string }>;
  value: string[];
  onChange: (v: string[]) => void;
  allLabel: string;
}) {
  return (
    <div className="wf-field">
      <span className="wf-label">{label}</span>
      <div className="wf-chips">
        <button type="button" className={`wf-chip${value.length === 0 ? " on" : ""}`} aria-pressed={value.length === 0} onClick={() => onChange([])}>
          {allLabel}
        </button>
        {options.map((o) => {
          const on = value.includes(o.value);
          return (
            <button
              key={o.value}
              type="button"
              className={`wf-chip${on ? " on" : ""}`}
              aria-pressed={on}
              onClick={() => onChange(on ? value.filter((x) => x !== o.value) : [...value, o.value])}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Free-text list (comma separated). Empty = all. */
function ListInput({ id, label, value, onChange, placeholder, hint }: { id: string; label: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string; hint?: string }) {
  return (
    <div className="wf-field">
      <label className="wf-label" htmlFor={id}>
        {label}
      </label>
      <input id={id} className="wf-input" defaultValue={value.join(", ")} placeholder={placeholder} onBlur={(e) => onChange(toList(e.target.value))} />
      {hint && <p className="wf-hint">{hint}</p>}
    </div>
  );
}

const OPEN_SOURCES: Array<[string, string, string]> = [
  ["contact", "Contact", "جهة الاتصال"],
  ["user", "Team member", "موظف"],
  ["workflow", "Workflow", "أتمتة"],
  ["api", "API", "API"],
  ["ad", "Click-to-chat ad", "إعلان"],
  ["widget", "Website widget", "أداة الموقع"],
];
const CLOSE_SOURCES: Array<[string, string, string]> = [
  ["user", "Team member", "موظف"],
  ["workflow", "Workflow", "أتمتة"],
  ["ai", "AI agent", "وكيل الذكاء"],
  ["auto_close", "Auto-close", "إغلاق تلقائي"],
  ["api", "API", "API"],
];
const CHANNELS = ["whatsapp", "instagram", "facebook", "telegram", "webchat", "tiktok"];

function ParityTriggerFields({ triggerType, cfg, set, tx }: { triggerType: WorkflowTriggerType; cfg: Cfg; set: (patch: Cfg) => void; tx: Tx }) {
  const stages = useLifecycleStages();
  const defs = useCustomFieldDefs();
  const categories = useClosingCategories();
  const opts = (src: Array<[string, string, string]>) => src.map(([value, en, ar]) => ({ value, label: tx(en, ar) }));
  switch (triggerType) {
    case "conversation_opened":
      return (
        <>
          <ChipSet label={tx("Opened by", "فُتحت بواسطة")} options={opts(OPEN_SOURCES)} value={list(cfg.sources)} onChange={(v) => set({ sources: v })} allLabel={tx("Any", "أي مصدر")} />
          <p className="wf-hint">
            {tx("“Contact” doesn't include ads or the website widget; pick those separately.", "«جهة الاتصال» لا تشمل الإعلانات ولا أداة الموقع؛ اخترها بشكل منفصل.")}
          </p>
        </>
      );
    case "conversation_closed":
      return (
        <>
          <ChipSet label={tx("Closed by", "أُغلقت بواسطة")} options={opts(CLOSE_SOURCES)} value={list(cfg.sources)} onChange={(v) => set({ sources: v })} allLabel={tx("Any", "أي جهة")} />
          {categories.length ? (
            <ChipSet
              label={tx("Closing category", "تصنيف الإغلاق")}
              options={categories.map((c) => ({ value: c.name, label: c.name }))}
              value={list(cfg.categoryNames)}
              onChange={(v) => set({ categoryNames: v })}
              allLabel={tx("Any", "أي تصنيف")}
            />
          ) : (
            <ListInput id="wf-trg-cats" label={tx("Closing categories (comma separated)", "تصنيفات الإغلاق (مفصولة بفواصل)")} value={list(cfg.categoryNames)} onChange={(v) => set({ categoryNames: v })} placeholder={tx("Lost, Spam", "خسارة، مزعج")} hint={tx("Leave empty for any category.", "اتركه فارغًا لأي تصنيف.")} />
          )}
        </>
      );
    case "contact_tag_updated":
      return (
        <>
          <div className="wf-field">
            <label className="wf-label" htmlFor="wf-trg-act">
              {tx("When a tag is", "عندما يكون الوسم")}
            </label>
            <select id="wf-trg-act" className="wf-input" value={(cfg.action as string) ?? "any"} onChange={(e) => set({ action: e.target.value })}>
              <option value="any">{tx("Added or removed", "مُضافًا أو مُزالًا")}</option>
              <option value="added">{tx("Added", "مُضافًا")}</option>
              <option value="removed">{tx("Removed", "مُزالًا")}</option>
            </select>
          </div>
          <ListInput id="wf-trg-tags" label={tx("Tags (comma separated)", "الوسوم (مفصولة بفواصل)")} value={list(cfg.tags)} onChange={(v) => set({ tags: v })} placeholder="vip, wholesale" hint={tx("Leave empty for any tag.", "اتركه فارغًا لأي وسم.")} />
        </>
      );
    case "contact_field_updated":
      return (
        <ChipSet
          label={tx("Fields", "الحقول")}
          options={[
            ...STANDARD_CONTACT_FIELDS.map((f) => ({ value: f, label: tx(...(CONTACT_FIELD_LABEL[f] ?? [f, f])) })),
            ...defs.map((d) => ({ value: d.key, label: tx(d.label, d.labelAr || d.label) })),
          ]}
          value={list(cfg.fields)}
          onChange={(v) => set({ fields: v })}
          allLabel={tx("Any field", "أي حقل")}
        />
      );
    case "lifecycle_updated":
      return (
        <>
          {stages.length ? (
            <ChipSet label={tx("Moved into", "انتقلت إلى")} options={stages.map((s) => ({ value: s.key, label: s.name }))} value={list(cfg.stages)} onChange={(v) => set({ stages: v })} allLabel={tx("Any stage", "أي مرحلة")} />
          ) : (
            <ListInput id="wf-trg-stages" label={tx("Stage keys (comma separated)", "مفاتيح المراحل (مفصولة بفواصل)")} value={list(cfg.stages)} onChange={(v) => set({ stages: v })} placeholder="customer, hot_lead" />
          )}
          <label className="wf-check">
            <input type="checkbox" checked={cfg.includeCleared === true} onChange={(e) => set({ includeCleared: e.target.checked })} />
            {tx("Also when the stage is cleared", "وأيضًا عند مسح المرحلة")}
          </label>
        </>
      );
    case "click_to_chat_ad":
      return (
        <ListInput
          id="wf-trg-ads"
          label={tx("Only these ad ids (optional)", "هذه الإعلانات فقط (اختياري)")}
          value={list(cfg.adIds)}
          onChange={(v) => set({ adIds: v })}
          placeholder="120210000000000"
          hint={tx("Leave empty to run for every ad. Ad ids are in Ads → each ad's details.", "اتركه فارغًا ليعمل مع كل إعلان. معرّفات الإعلانات في قسم الإعلانات ← تفاصيل كل إعلان.")}
        />
      );
    case "order_created":
      return (
        <div className="wf-field">
          <label className="wf-label" htmlFor="wf-trg-min">
            {tx("Minimum order value (optional)", "الحد الأدنى لقيمة الطلب (اختياري)")}
          </label>
          <input
            id="wf-trg-min"
            className="wf-input"
            type="number"
            min={0}
            value={cfg.minValue === undefined || cfg.minValue === null ? "" : String(cfg.minValue)}
            onChange={(e) => set({ minValue: e.target.value === "" ? undefined : Number(e.target.value) })}
          />
        </div>
      );
    case "message_received":
      return (
        <>
          <ChipSet label={tx("Channels", "القنوات")} options={CHANNELS.map((c) => ({ value: c, label: c }))} value={list(cfg.channels)} onChange={(v) => set({ channels: v })} allLabel={tx("Any", "أي قناة")} />
          <ListInput
            id="wf-trg-kw"
            label={tx("Only messages containing (optional)", "فقط الرسائل التي تحتوي على (اختياري)")}
            value={list(cfg.keywords)}
            onChange={(v) => set({ keywords: v })}
            placeholder={tx("price, order", "سعر، طلب")}
            hint={tx("Any one of these words, case-insensitive.", "أي كلمة من هذه الكلمات، دون تمييز حالة الأحرف.")}
          />
        </>
      );
    case "manual":
      return (
        <div className="wf-callout info">
          {tx(
            "This workflow runs only when another workflow's “Trigger another workflow” step, the API or the AI agent starts it.",
            "تعمل هذه الأتمتة فقط عندما تبدأها خطوة «تشغيل أتمتة أخرى» في أتمتة ثانية، أو عبر الـAPI، أو وكيل الذكاء الاصطناعي.",
          )}
        </div>
      );
    case "shortcut":
      return (
        <div className="wf-callout info">
          {tx("Agents run this workflow on a conversation from the Inbox shortcuts menu.", "يشغّل الموظفون هذه الأتمتة على محادثة من قائمة الاختصارات في صندوق الوارد.")}
        </div>
      );
    default:
      return null;
  }
}

function WebhookMapping({ cfg, set, tx }: { cfg: Cfg; set: (patch: Cfg) => void; tx: Tx }) {
  const identifier = cfg.identifier as { type: "id" | "email" | "phone"; path: string } | undefined | null;
  const vars = (cfg.variables as Array<{ path: string; var: string }> | undefined) ?? [];
  return (
    <>
      <div className="wf-field">
        <label className="wf-label" htmlFor="wf-wh-idt">
          {tx("Find the contact by", "إيجاد جهة الاتصال حسب")}
        </label>
        <select
          id="wf-wh-idt"
          className="wf-input"
          value={identifier?.type ?? ""}
          onChange={(e) => set({ identifier: e.target.value ? { type: e.target.value, path: identifier?.path ?? "" } : undefined })}
        >
          <option value="">{tx("Don't look up a contact", "بدون البحث عن جهة اتصال")}</option>
          <option value="id">{tx("Contact id", "معرّف جهة الاتصال")}</option>
          <option value="email">{tx("Email", "البريد الإلكتروني")}</option>
          <option value="phone">{tx("Phone", "الهاتف")}</option>
        </select>
        {identifier && (
          <input
            className="wf-input mono"
            dir="ltr"
            aria-label={tx("JSON path of the identifier", "مسار JSON للمعرّف")}
            placeholder="$.customer.phone"
            value={identifier.path}
            onChange={(e) => set({ identifier: { ...identifier, path: e.target.value } })}
          />
        )}
        <p className="wf-hint">
          {tx("When no contact matches, nothing runs. Contacts are never created here.", "عند عدم وجود جهة اتصال مطابقة لا يعمل شيء. لا تُنشأ جهات اتصال من هنا.")}
        </p>
      </div>
      <div className="wf-field">
        <span className="wf-label">{tx("Save from the request body", "الحفظ من جسم الطلب")}</span>
        {vars.map((v, i) => (
          <div className="wf-kv" key={i}>
            <input className="wf-input mono" dir="ltr" aria-label={tx("JSON path", "مسار JSON")} placeholder="$.order.total" value={v.path} onChange={(e) => set({ variables: vars.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)) })} />
            <input className="wf-input mono" dir="ltr" aria-label={tx("Variable name", "اسم المتغير")} placeholder="total" maxLength={30} value={v.var} onChange={(e) => set({ variables: vars.map((x, j) => (j === i ? { ...x, var: e.target.value } : x)) })} />
            <button type="button" className="btn icon ghost sm" aria-label={tx("Remove variable", "حذف المتغير")} onClick={() => set({ variables: vars.filter((_, j) => j !== i) })}>
              <IconX w={12} />
            </button>
          </div>
        ))}
        <button type="button" className="btn sm" disabled={vars.length >= 10} onClick={() => set({ variables: [...vars, { path: "$.", var: "" }] })}>
          {tx("+ Add variable", "+ إضافة متغير")}
        </button>
        <p className="wf-hint">{tx("Up to 10 variables, used as {{vars.name}}.", "حتى 10 متغيرات، تُستخدم بالشكل {{vars.name}}.")}</p>
      </div>
    </>
  );
}

export function TriggerConfigFields({
  triggerType,
  triggerConfig,
  onChange,
  workflowId,
  webhookSecret,
  stageOptions,
  variables = [],
  tx,
}: {
  triggerType: WorkflowTriggerType;
  triggerConfig: Record<string, unknown>;
  onChange: (config: Record<string, unknown>) => void;
  workflowId: string | null;
  webhookSecret: string | null;
  stageOptions: Array<{ id: string; label: string }>;
  variables?: WorkflowVariable[];
  tx: Tx;
}) {
  const set = (patch: Cfg) => {
    const next = { ...triggerConfig, ...patch };
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k];
    onChange(next);
  };
  const conditions = (triggerConfig.conditions as PayloadCondition[] | undefined) ?? [];
  const supportsConditions = triggerType !== "schedule" && triggerType !== "manual";
  const conditionsBlock = supportsConditions && (
    <details className="wf-details" open={conditions.length > 0}>
      <summary>{tx(`Trigger conditions (${conditions.length})`, `شروط المُشغّل (${conditions.length})`)}</summary>
      <PayloadConditionsEditor
        conditions={conditions}
        match={(triggerConfig.conditionsMatch as "all" | "any") ?? "all"}
        onChange={(c, m) => set({ conditions: c.length ? c : undefined, conditionsMatch: c.length > 1 ? m : undefined })}
        variables={variables}
        tx={tx}
      />
    </details>
  );

  if (triggerType === "ticket_stage_changed") {
    return (
      <>
        <div className="wf-field">
          <label className="wf-label" htmlFor="wf-trg-stage">
            {tx("Only for this stage (optional)", "لهذه المرحلة فقط (اختياري)")}
          </label>
          <select id="wf-trg-stage" className="wf-input" value={(triggerConfig.stageId as string) ?? ""} onChange={(e) => set({ stageId: e.target.value || undefined })}>
            <option value="">{tx("Any stage", "أي مرحلة")}</option>
            {stageOptions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        {conditionsBlock}
      </>
    );
  }

  if (triggerType === "schedule") {
    return (
      <>
        <div className="wf-field">
          <label className="wf-label" htmlFor="wf-trg-cron">
            {tx("Cron expression", "تعبير كرون")}
          </label>
          <input id="wf-trg-cron" className="wf-input mono" dir="ltr" value={(triggerConfig.cron as string) ?? ""} onChange={(e) => onChange({ ...triggerConfig, cron: e.target.value })} placeholder="0 9 * * *" />
          <p className="wf-hint">{tx("e.g. “0 9 * * *” runs every day at 9am.", "مثال: «0 9 * * *» يعمل كل يوم الساعة 9 صباحًا.")}</p>
        </div>
        <div className="wf-field">
          <label className="wf-label" htmlFor="wf-trg-tz">
            {tx("Timezone", "المنطقة الزمنية")}
          </label>
          <input id="wf-trg-tz" className="wf-input" dir="ltr" value={(triggerConfig.timezone as string) ?? "Asia/Riyadh"} onChange={(e) => onChange({ ...triggerConfig, timezone: e.target.value })} />
        </div>
      </>
    );
  }

  if (triggerType === "webhook") {
    const url = workflowId ? `${API_BASE}/webhooks/workflows/${workflowId}` : null;
    return (
      <>
        {!url || !webhookSecret ? (
          <div className="wf-callout info">
            {tx(
              "The webhook URL and secret will appear here after you save this workflow for the first time.",
              "سيظهر رابط الويبهوك والمفتاح السري هنا بعد حفظ هذه الأتمتة لأول مرة.",
            )}
          </div>
        ) : (
          <>
            <div className="wf-field">
              <label className="wf-label" htmlFor="wf-trg-url">
                {tx("Webhook URL", "رابط الويبهوك")}
              </label>
              <input id="wf-trg-url" className="wf-input" dir="ltr" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
            </div>
            <div className="wf-field">
              <label className="wf-label" htmlFor="wf-trg-secret">
                {tx("Secret", "المفتاح السري")}
              </label>
              <input id="wf-trg-secret" className="wf-input" dir="ltr" readOnly value={webhookSecret} onFocus={(e) => e.currentTarget.select()} />
            </div>
            <p className="wf-hint">
              {tx(
                "Sign requests with an X-Workflow-Signature header: hex-encoded HMAC-SHA256 of the raw request body, keyed with this secret.",
                "وقّع الطلبات برأس X-Workflow-Signature: قيمة HMAC-SHA256 بترميز hex لجسم الطلب الخام، باستخدام هذا المفتاح السري.",
              )}
            </p>
          </>
        )}
        <WebhookMapping cfg={triggerConfig} set={set} tx={tx} />
        {conditionsBlock}
      </>
    );
  }

  return (
    <>
      <ParityTriggerFields triggerType={triggerType} cfg={triggerConfig} set={set} tx={tx} />
      {conditionsBlock}
    </>
  );
}
