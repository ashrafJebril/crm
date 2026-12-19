// Config forms for the respond.io parity steps.
import { useState } from "react";
import type { Tx } from "@/lib/tx";
import { IconX } from "@/icons";
import {
  HTTP_METHODS,
  MAX_BRANCHES,
  MAX_CHOICE_LENGTH,
  MAX_CHOICE_OPTIONS,
  MAX_HTTP_HEADERS,
  MAX_JUMPS,
  MAX_MAPPINGS,
  MAX_QUESTION_TIMEOUT_MINUTES,
  QUESTION_TYPES,
  STANDARD_CONTACT_FIELDS,
  WEEKDAYS,
  type AddCommentConfig,
  type AskQuestionConfig,
  type AssignConfig,
  type BranchConfig,
  type BranchDef,
  type CloseConversationConfig,
  type CreateOrderConfig,
  type DateTimeConfig,
  type FieldAssignment,
  type HttpRequestConfig,
  type JumpToConfig,
  type SendCapiEventConfig,
  type TimeRange,
  type TriggerWorkflowConfig,
  type UpdateLifecycleConfig,
  type Weekday,
  type WorkflowStepGraph,
} from "../types";
import { CONTACT_FIELD_LABEL, STEP_META, type WorkflowVariable } from "../stepMeta";
import { orderedStepIds } from "../graph";
import { VariableMentionField } from "../VariableMentionField";
import { ConditionGroupEditor } from "./ConditionEditor";
import {
  useClosingCategories,
  useCustomFieldDefs,
  useLifecycleStages,
  useManualWorkflows,
  useTeamMembers,
  useTeams,
} from "./dataSources";

const VAR_HINT = (tx: Tx) => tx("You can use variables like {{vars.city}} or {{trigger.contact.name}}.", "يمكنك استخدام متغيرات مثل {{vars.city}} أو {{trigger.contact.name}}.");

function Field({ label, htmlFor, children, hint }: { label: string; htmlFor?: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="wf-field">
      <label className="wf-label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {hint && <p className="wf-hint">{hint}</p>}
    </div>
  );
}

// ── assign ────────────────────────────────────────────────────────────────────

export function AssignConfigForm({ config, onChange, tx }: { config: AssignConfig; onChange: (c: AssignConfig) => void; tx: Tx }) {
  const members = useTeamMembers();
  const teams = useTeams();
  return (
    <>
      <Field label={tx("Assign to", "إسناد إلى")} htmlFor="wf-as-target">
        <select
          id="wf-as-target"
          className="wf-input"
          value={config.target}
          onChange={(e) => {
            const target = e.target.value as AssignConfig["target"];
            if (target === "team") onChange({ target, teamId: "", mode: "round_robin", onlineOnly: false });
            else if (target === "workspace") onChange({ target, mode: "round_robin", onlineOnly: false });
            else if (target === "user") onChange({ target, userId: "" });
            else onChange({ target });
          }}
        >
          <option value="user">{tx("A specific team member", "موظف محدد")}</option>
          <option value="team">{tx("Someone in a team", "موظف من فريق")}</option>
          <option value="workspace">{tx("Someone in the workspace", "موظف من مساحة العمل")}</option>
          <option value="ai">{tx("The AI agent", "وكيل الذكاء الاصطناعي")}</option>
          <option value="unassign">{tx("Nobody (unassign)", "لا أحد (إلغاء الإسناد)")}</option>
        </select>
      </Field>
      {config.target === "user" && (
        <Field label={tx("Team member", "الموظف")} htmlFor="wf-as-user">
          {members.length ? (
            <select id="wf-as-user" className="wf-input" value={config.userId ?? ""} onChange={(e) => onChange({ ...config, userId: e.target.value })}>
              <option value="">{tx("Choose…", "اختر…")}</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          ) : (
            <input id="wf-as-user" className="wf-input mono" dir="ltr" value={config.userId ?? ""} onChange={(e) => onChange({ ...config, userId: e.target.value })} />
          )}
        </Field>
      )}
      {config.target === "team" && (
        <Field label={tx("Team", "الفريق")} htmlFor="wf-as-team">
          {teams.length ? (
            <select id="wf-as-team" className="wf-input" value={config.teamId ?? ""} onChange={(e) => onChange({ ...config, teamId: e.target.value })}>
              <option value="">{tx("Choose a team…", "اختر فريقًا…")}</option>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          ) : (
            <input id="wf-as-team" className="wf-input mono" dir="ltr" placeholder={tx("Team id", "معرّف الفريق")} value={config.teamId ?? ""} onChange={(e) => onChange({ ...config, teamId: e.target.value })} />
          )}
        </Field>
      )}
      {(config.target === "team" || config.target === "workspace") && (
        <>
          <Field label={tx("How to pick", "طريقة الاختيار")} htmlFor="wf-as-mode">
            <select id="wf-as-mode" className="wf-input" value={config.mode ?? "round_robin"} onChange={(e) => onChange({ ...config, mode: e.target.value as AssignConfig["mode"] })}>
              <option value="round_robin">{tx("Round robin (take turns)", "بالتناوب")}</option>
              <option value="least_open">{tx("Least open conversations", "الأقل محادثات مفتوحة")}</option>
              {config.target === "team" && <option value="manual">{tx("Team only (no person)", "الفريق فقط (بلا موظف)")}</option>}
            </select>
          </Field>
          <label className="wf-check">
            <input type="checkbox" checked={!!config.onlineOnly} onChange={(e) => onChange({ ...config, onlineOnly: e.target.checked })} />
            {tx("Only team members who are online", "الموظفون المتصلون فقط")}
          </label>
        </>
      )}
    </>
  );
}

// ── conversation ──────────────────────────────────────────────────────────────

export function OpenConversationConfigForm({ tx }: { tx: Tx }) {
  return (
    <p className="wf-hint">
      {tx(
        "Opens the contact's conversation (or reopens it if closed). A message sent by a workflow doesn't open a closed conversation on its own, so put this step before it.",
        "يفتح محادثة جهة الاتصال (أو يعيد فتحها إن كانت مغلقة). الرسالة المرسلة من الأتمتة لا تفتح المحادثة المغلقة وحدها، لذا ضع هذه الخطوة قبلها.",
      )}
    </p>
  );
}

export function CloseConversationConfigForm({ config, onChange, tx }: { config: CloseConversationConfig; onChange: (c: CloseConversationConfig) => void; tx: Tx }) {
  const cats = useClosingCategories();
  return (
    <>
      <Field label={tx("Closing category (optional)", "تصنيف الإغلاق (اختياري)")} htmlFor="wf-cl-cat">
        <input id="wf-cl-cat" className="wf-input" list="wf-cl-cats" value={config.categoryName ?? ""} onChange={(e) => onChange({ ...config, categoryName: e.target.value })} />
        <datalist id="wf-cl-cats">
          {cats.map((c) => (
            <option key={c.id} value={c.name} />
          ))}
        </datalist>
      </Field>
      <Field label={tx("Summary (optional)", "الملخص (اختياري)")} htmlFor="wf-cl-sum" hint={VAR_HINT(tx)}>
        <textarea id="wf-cl-sum" className="wf-input" rows={3} maxLength={2000} value={config.summary ?? ""} onChange={(e) => onChange({ ...config, summary: e.target.value })} />
      </Field>
    </>
  );
}

export function AddCommentConfigForm({
  config,
  onChange,
  variables,
  tx,
}: {
  config: AddCommentConfig;
  onChange: (c: AddCommentConfig) => void;
  variables: WorkflowVariable[];
  tx: Tx;
}) {
  const members = useTeamMembers();
  const mentions = config.mentions ?? [];
  return (
    <>
      <div className="wf-field">
        <span className="wf-label">{tx("Note", "الملاحظة")}</span>
        <VariableMentionField
          value={config.text}
          onChange={(text) => onChange({ ...config, text })}
          variables={variables}
          placeholder={tx("Write a note for the team…", "اكتب ملاحظة للفريق…")}
          hint={tx("Only your team sees this note.", "يرى فريقك فقط هذه الملاحظة.")}
          insertLabel={tx("Insert:", "إدراج:")}
        />
      </div>
      {members.length > 0 && (
        <div className="wf-field">
          <span className="wf-label">{tx("Mention (they get notified)", "إشارة (يصلهم تنبيه)")}</span>
          <div className="wf-chips">
            {members.map((m) => {
              const on = mentions.includes(m.id);
              return (
                <button
                  key={m.id}
                  type="button"
                  className={`wf-chip${on ? " on" : ""}`}
                  aria-pressed={on}
                  onClick={() => onChange({ ...config, mentions: on ? mentions.filter((x) => x !== m.id) : [...mentions, m.id] })}
                >
                  @{m.name}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}

// ── logic ─────────────────────────────────────────────────────────────────────

export function JumpToConfigForm({
  config,
  onChange,
  graph,
  selfId,
  tx,
}: {
  config: JumpToConfig;
  onChange: (c: JumpToConfig) => void;
  graph: WorkflowStepGraph;
  selfId: string;
  tx: Tx;
}) {
  const order = orderedStepIds(graph).filter((id) => id !== selfId);
  return (
    <>
      <Field label={tx("Jump to step", "الانتقال إلى الخطوة")} htmlFor="wf-jt-step">
        <select id="wf-jt-step" className="wf-input" value={config.stepId} onChange={(e) => onChange({ ...config, stepId: e.target.value })}>
          <option value="">{tx("Choose a step…", "اختر خطوة…")}</option>
          {order.map((id, i) => {
            const m = STEP_META[graph.steps[id].type];
            return (
              <option key={id} value={id}>
                {i + 1}. {tx(m.en, m.ar)}
              </option>
            );
          })}
        </select>
      </Field>
      <Field
        label={tx("Maximum jumps", "الحد الأقصى للانتقالات")}
        htmlFor="wf-jt-max"
        hint={tx("After this many jumps the run continues with the next step.", "بعد هذا العدد من الانتقالات يكمل التشغيل إلى الخطوة التالية.")}
      >
        <input
          id="wf-jt-max"
          className="wf-input"
          type="number"
          min={1}
          max={MAX_JUMPS}
          value={Number.isFinite(config.maxJumps) ? config.maxJumps : ""}
          onChange={(e) => onChange({ ...config, maxJumps: e.target.value === "" ? Number.NaN : Number(e.target.value) })}
        />
      </Field>
    </>
  );
}

export function TriggerWorkflowConfigForm({
  config,
  onChange,
  workflowId,
  tx,
}: {
  config: TriggerWorkflowConfig;
  onChange: (c: TriggerWorkflowConfig) => void;
  workflowId: string | null;
  tx: Tx;
}) {
  const workflows = useManualWorkflows(workflowId);
  const target = workflows.find((w) => w.id === config.workflowId);
  const targetSteps = target ? orderedStepIds(target.steps) : [];
  return (
    <>
      <Field
        label={tx("Workflow to start", "الأتمتة المراد تشغيلها")}
        htmlFor="wf-tw-wf"
        hint={tx("Only workflows with the Manual trigger are listed. It must be published to run.", "تظهر فقط الأتمتة ذات المُشغّل «يدوي». ويجب أن تكون منشورة لتعمل.")}
      >
        <select id="wf-tw-wf" className="wf-input" value={config.workflowId} onChange={(e) => onChange({ workflowId: e.target.value })}>
          <option value="">{tx("Choose a workflow…", "اختر أتمتة…")}</option>
          {workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
              {w.status !== "active" ? ` (${tx("not published", "غير منشورة")})` : ""}
            </option>
          ))}
        </select>
      </Field>
      {target && targetSteps.length > 0 && (
        <Field label={tx("Start at", "البدء من")} htmlFor="wf-tw-step">
          <select id="wf-tw-step" className="wf-input" value={config.stepId ?? ""} onChange={(e) => onChange({ ...config, stepId: e.target.value || undefined })}>
            <option value="">{tx("The beginning", "البداية")}</option>
            {targetSteps.map((id, i) => {
              const m = STEP_META[target.steps.steps[id].type];
              return (
                <option key={id} value={id}>
                  {i + 1}. {tx(m.en, m.ar)}
                </option>
              );
            })}
          </select>
        </Field>
      )}
    </>
  );
}

const DAY_LABEL: Record<Weekday, [string, string]> = {
  mon: ["Monday", "الإثنين"],
  tue: ["Tuesday", "الثلاثاء"],
  wed: ["Wednesday", "الأربعاء"],
  thu: ["Thursday", "الخميس"],
  fri: ["Friday", "الجمعة"],
  sat: ["Saturday", "السبت"],
  sun: ["Sunday", "الأحد"],
};

const COMMON_TIMEZONES = ["Asia/Amman", "Asia/Riyadh", "Asia/Dubai", "Asia/Kuwait", "Asia/Qatar", "Asia/Baghdad", "Africa/Cairo", "Europe/London", "UTC"];

export function DateTimeConfigForm({ config, onChange, tx }: { config: DateTimeConfig; onChange: (c: DateTimeConfig) => void; tx: Tx }) {
  const setDay = (day: Weekday, ranges: TimeRange[]) => {
    if (config.mode !== "business_hours") return;
    const hours = { ...config.hours };
    if (ranges.length) hours[day] = ranges;
    else delete hours[day];
    onChange({ ...config, hours });
  };
  return (
    <>
      <Field label={tx("Time zone", "المنطقة الزمنية")} htmlFor="wf-dt-tz">
        <input id="wf-dt-tz" className="wf-input" dir="ltr" list="wf-dt-tzs" value={config.timezone} onChange={(e) => onChange({ ...config, timezone: e.target.value })} />
        <datalist id="wf-dt-tzs">
          {COMMON_TIMEZONES.map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
      </Field>
      <Field label={tx("Check", "التحقق من")} htmlFor="wf-dt-mode">
        <select
          id="wf-dt-mode"
          className="wf-input"
          value={config.mode}
          onChange={(e) =>
            onChange(
              e.target.value === "date_range"
                ? { timezone: config.timezone, mode: "date_range", from: "", to: "" }
                : { timezone: config.timezone, mode: "business_hours", hours: {} },
            )
          }
        >
          <option value="business_hours">{tx("Business hours", "ساعات العمل")}</option>
          <option value="date_range">{tx("A date range", "فترة زمنية محددة")}</option>
        </select>
      </Field>
      {config.mode === "business_hours" ? (
        <div className="wf-field">
          <span className="wf-label">{tx("Hours per day", "الساعات لكل يوم")}</span>
          {WEEKDAYS.map((day) => {
            const ranges = config.hours?.[day] ?? [];
            return (
              <div className="wf-day" key={day}>
                <label className="wf-check">
                  <input type="checkbox" checked={ranges.length > 0} onChange={(e) => setDay(day, e.target.checked ? [{ from: "09:00", to: "17:00" }] : [])} />
                  {tx(...DAY_LABEL[day])}
                </label>
                {ranges.map((r, i) => (
                  <div className="wf-day-range" key={i}>
                    <input
                      type="time"
                      className="wf-input"
                      aria-label={tx("From", "من")}
                      value={r.from}
                      onChange={(e) => setDay(day, ranges.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))}
                    />
                    <span>–</span>
                    <input
                      type="time"
                      className="wf-input"
                      aria-label={tx("To", "إلى")}
                      value={r.to}
                      onChange={(e) => setDay(day, ranges.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))}
                    />
                    <button type="button" className="btn icon ghost sm" aria-label={tx("Remove range", "حذف الفترة")} onClick={() => setDay(day, ranges.filter((_, j) => j !== i))}>
                      <IconX w={12} />
                    </button>
                  </div>
                ))}
                {ranges.length > 0 && ranges.length < 5 && (
                  <button type="button" className="btn sm ghost" onClick={() => setDay(day, [...ranges, { from: "18:00", to: "21:00" }])}>
                    {tx("+ Add hours", "+ إضافة فترة")}
                  </button>
                )}
              </div>
            );
          })}
          <p className="wf-hint">
            {tx(
              "Inside these hours the run continues down Success; outside them it goes down Failure. A range ending before it starts (22:00–02:00) spans midnight.",
              "ضمن هذه الساعات يكمل التشغيل في مسار النجاح، وخارجها في مسار الفشل. الفترة التي تنتهي قبل بدايتها (22:00–02:00) تمتد بعد منتصف الليل.",
            )}
          </p>
        </div>
      ) : (
        <div className="wf-row">
          <Field label={tx("From", "من")} htmlFor="wf-dt-from">
            <input id="wf-dt-from" type="datetime-local" className="wf-input" value={config.from} onChange={(e) => onChange({ ...config, from: e.target.value.slice(0, 16) })} />
          </Field>
          <Field label={tx("To", "إلى")} htmlFor="wf-dt-to">
            <input id="wf-dt-to" type="datetime-local" className="wf-input" value={config.to} onChange={(e) => onChange({ ...config, to: e.target.value.slice(0, 16) })} />
          </Field>
        </div>
      )}
    </>
  );
}

// ── branch ────────────────────────────────────────────────────────────────────

export const newBranchId = () => `b_${Math.random().toString(36).slice(2, 8)}`;

export function BranchConfigForm({
  config,
  onChange,
  variables,
  tx,
}: {
  config: BranchConfig;
  onChange: (c: BranchConfig) => void;
  variables: WorkflowVariable[];
  tx: Tx;
}) {
  const [open, setOpen] = useState<string | null>(config.branches[0]?.id ?? null);
  const setBranch = (id: string, patch: Partial<BranchDef>) => onChange({ branches: config.branches.map((b) => (b.id === id ? { ...b, ...patch } : b)) });
  return (
    <>
      {config.branches.map((b, i) => (
        <div className="wf-branch-card" key={b.id}>
          <div className="wf-cond-head">
            <button type="button" className="wf-branch-toggle" aria-expanded={open === b.id} onClick={() => setOpen(open === b.id ? null : b.id)}>
              {b.label || tx(`Branch ${i + 1}`, `المسار ${i + 1}`)}
              <span className="wf-hint"> · {tx(`${b.conditions.length} conditions`, `${b.conditions.length} شروط`)}</span>
            </button>
            <button
              type="button"
              className="btn icon ghost sm"
              aria-label={tx("Clone branch", "نسخ المسار")}
              title={tx("Clone branch", "نسخ المسار")}
              disabled={config.branches.length >= MAX_BRANCHES}
              onClick={() => {
                const copy = { ...structuredClone(b), id: newBranchId(), label: `${b.label || tx(`Branch ${i + 1}`, `المسار ${i + 1}`)} ${tx("(copy)", "(نسخة)")}` };
                onChange({ branches: [...config.branches.slice(0, i + 1), copy, ...config.branches.slice(i + 1)] });
              }}
            >
              ⧉
            </button>
            <button type="button" className="btn icon ghost sm" aria-label={tx("Delete branch", "حذف المسار")} onClick={() => onChange({ branches: config.branches.filter((x) => x.id !== b.id) })}>
              <IconX w={12} />
            </button>
          </div>
          {open === b.id && (
            <>
              <Field label={tx("Branch name", "اسم المسار")} htmlFor={`wf-br-${b.id}`}>
                <input id={`wf-br-${b.id}`} className="wf-input" maxLength={40} value={b.label} onChange={(e) => setBranch(b.id, { label: e.target.value })} />
              </Field>
              <ConditionGroupEditor group={b} onChange={(g) => setBranch(b.id, g)} variables={variables} tx={tx} />
            </>
          )}
        </div>
      ))}
      <button
        type="button"
        className="btn sm"
        disabled={config.branches.length >= MAX_BRANCHES}
        onClick={() => {
          const id = newBranchId();
          onChange({ branches: [...config.branches, { id, label: tx(`Branch ${config.branches.length + 1}`, `المسار ${config.branches.length + 1}`), match: "all", conditions: [] }] });
          setOpen(id);
        }}
      >
        {tx("+ Add branch", "+ إضافة مسار")}
      </button>
      <p className="wf-hint">
        {tx(
          `Branches are checked top to bottom against live contact and conversation data; the first match wins. Up to ${MAX_BRANCHES} branches plus Else.`,
          `تُفحص المسارات من الأعلى للأسفل على بيانات جهة الاتصال والمحادثة الحالية، وأول تطابق يفوز. حتى ${MAX_BRANCHES} مسارات بالإضافة إلى «غير ذلك».`,
        )}
      </p>
    </>
  );
}

// ── integrations ──────────────────────────────────────────────────────────────

export function HttpRequestConfigForm({ config, onChange, tx }: { config: HttpRequestConfig; onChange: (c: HttpRequestConfig) => void; tx: Tx }) {
  const headers = config.headers ?? [];
  const mappings = config.mappings ?? [];
  const hasBody = config.method !== "GET" && config.method !== "DELETE";
  return (
    <>
      <div className="wf-row" style={{ gridTemplateColumns: "110px minmax(0,1fr)" }}>
        <Field label={tx("Method", "الطريقة")} htmlFor="wf-http-m">
          <select id="wf-http-m" className="wf-input" value={config.method} onChange={(e) => onChange({ ...config, method: e.target.value as HttpRequestConfig["method"] })}>
            {HTTP_METHODS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </Field>
        <Field label={tx("URL", "الرابط")} htmlFor="wf-http-url">
          <input id="wf-http-url" className="wf-input mono" dir="ltr" placeholder="https://api.example.com/orders/{{vars.orderId}}" value={config.url} onChange={(e) => onChange({ ...config, url: e.target.value })} />
        </Field>
      </div>
      <div className="wf-field">
        <span className="wf-label">{tx("Headers", "الترويسات")}</span>
        {headers.map((h, i) => (
          <div className="wf-kv" key={i}>
            <input className="wf-input mono" dir="ltr" aria-label={tx("Header name", "اسم الترويسة")} placeholder="Authorization" value={h.key} onChange={(e) => onChange({ ...config, headers: headers.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)) })} />
            <input className="wf-input mono" dir="ltr" aria-label={tx("Header value", "قيمة الترويسة")} value={h.value} onChange={(e) => onChange({ ...config, headers: headers.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
            <button type="button" className="btn icon ghost sm" aria-label={tx("Remove header", "حذف الترويسة")} onClick={() => onChange({ ...config, headers: headers.filter((_, j) => j !== i) })}>
              <IconX w={12} />
            </button>
          </div>
        ))}
        <button type="button" className="btn sm" disabled={headers.length >= MAX_HTTP_HEADERS} onClick={() => onChange({ ...config, headers: [...headers, { key: "", value: "" }] })}>
          {tx("+ Add header", "+ إضافة ترويسة")}
        </button>
      </div>
      {hasBody && (
        <>
          <Field label={tx("Content type", "نوع المحتوى")} htmlFor="wf-http-ct">
            <select id="wf-http-ct" className="wf-input" value={config.contentType ?? "application/json"} onChange={(e) => onChange({ ...config, contentType: e.target.value })}>
              <option value="application/json">application/json</option>
              <option value="application/x-www-form-urlencoded">application/x-www-form-urlencoded</option>
              <option value="text/plain">text/plain</option>
            </select>
          </Field>
          <Field label={tx("Body", "جسم الطلب")} htmlFor="wf-http-body" hint={VAR_HINT(tx)}>
            <textarea id="wf-http-body" className="wf-input mono" dir="ltr" rows={5} value={config.body ?? ""} onChange={(e) => onChange({ ...config, body: e.target.value })} placeholder={'{"phone": "{{trigger.contact.phone}}"}'} />
          </Field>
        </>
      )}
      <Field label={tx("Save the status code as (optional)", "حفظ رمز الحالة باسم (اختياري)")} htmlFor="wf-http-st">
        <input id="wf-http-st" className="wf-input mono" dir="ltr" placeholder="status" value={config.saveStatusAs ?? ""} onChange={(e) => onChange({ ...config, saveStatusAs: e.target.value })} />
      </Field>
      <div className="wf-field">
        <span className="wf-label">{tx("Save from the response", "الحفظ من الرد")}</span>
        {mappings.map((m, i) => (
          <div className="wf-kv" key={i}>
            <input className="wf-input mono" dir="ltr" aria-label={tx("JSON path", "مسار JSON")} placeholder="$.data.id" value={m.path} onChange={(e) => onChange({ ...config, mappings: mappings.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)) })} />
            <input className="wf-input mono" dir="ltr" aria-label={tx("Variable name", "اسم المتغير")} placeholder="orderId" value={m.var} onChange={(e) => onChange({ ...config, mappings: mappings.map((x, j) => (j === i ? { ...x, var: e.target.value } : x)) })} />
            <button type="button" className="btn icon ghost sm" aria-label={tx("Remove mapping", "حذف الربط")} onClick={() => onChange({ ...config, mappings: mappings.filter((_, j) => j !== i) })}>
              <IconX w={12} />
            </button>
          </div>
        ))}
        <button type="button" className="btn sm" disabled={mappings.length >= MAX_MAPPINGS} onClick={() => onChange({ ...config, mappings: [...mappings, { path: "$.", var: "" }] })}>
          {tx("+ Add mapping", "+ إضافة ربط")}
        </button>
        <p className="wf-hint">
          {tx(
            "Paths look like $.data.items[0].name. Saved values are available as {{vars.name}}. The request times out after 10 seconds; errors and non-2xx answers go down Failure. Private and internal addresses are blocked.",
            "المسارات بالشكل $.data.items[0].name. القيم المحفوظة متاحة بالشكل {{vars.name}}. تنتهي مهلة الطلب بعد 10 ثوانٍ؛ والأخطاء والردود غير 2xx تذهب إلى مسار الفشل. العناوين الخاصة والداخلية محظورة.",
          )}
        </p>
      </div>
    </>
  );
}

export function SendCapiEventConfigForm({ config, onChange, tx }: { config: SendCapiEventConfig; onChange: (c: SendCapiEventConfig) => void; tx: Tx }) {
  return (
    <>
      <Field label={tx("Event", "الحدث")} htmlFor="wf-capi-ev">
        <select id="wf-capi-ev" className="wf-input" value={config.eventName} onChange={(e) => onChange({ ...config, eventName: e.target.value as SendCapiEventConfig["eventName"] })}>
          <option value="Purchase">{tx("Purchase", "عملية شراء")}</option>
          <option value="Lead">{tx("Lead", "عميل محتمل")}</option>
        </select>
      </Field>
      {config.eventName === "Purchase" && (
        <div className="wf-row">
          <Field label={tx("Value", "القيمة")} htmlFor="wf-capi-v">
            <input id="wf-capi-v" className="wf-input" dir="ltr" placeholder="25 / {{vars.total}}" value={config.value ?? ""} onChange={(e) => onChange({ ...config, value: e.target.value })} />
          </Field>
          <Field label={tx("Currency", "العملة")} htmlFor="wf-capi-c">
            <input id="wf-capi-c" className="wf-input" dir="ltr" maxLength={3} placeholder="JOD" value={config.currency ?? ""} onChange={(e) => onChange({ ...config, currency: e.target.value.toUpperCase() })} />
          </Field>
        </div>
      )}
      <p className="wf-hint">
        {tx(
          "Sent to Meta for contacts who came from a click-to-chat ad, when Sales tracking is set up. Otherwise it's recorded as skipped.",
          "يُرسل إلى Meta لجهات الاتصال القادمة من إعلان «انقر للمراسلة» عند إعداد تتبع المبيعات، وإلا يُسجَّل كمتجاوز.",
        )}
      </p>
    </>
  );
}

// ── CRM data ──────────────────────────────────────────────────────────────────

export function UpdateLifecycleConfigForm({ config, onChange, tx }: { config: UpdateLifecycleConfig; onChange: (c: UpdateLifecycleConfig) => void; tx: Tx }) {
  const stages = useLifecycleStages();
  const CLEAR = "__clear__";
  return (
    <Field label={tx("Move the contact to", "نقل جهة الاتصال إلى")} htmlFor="wf-lc-key">
      {stages.length ? (
        <select
          id="wf-lc-key"
          className="wf-input"
          value={config.key === null ? CLEAR : config.key}
          onChange={(e) => onChange({ key: e.target.value === CLEAR ? null : e.target.value })}
        >
          <option value="">{tx("Choose a stage…", "اختر مرحلة…")}</option>
          {stages.map((s) => (
            <option key={s.key} value={s.key}>
              {s.name}
            </option>
          ))}
          <option value={CLEAR}>{tx("No stage (clear it)", "بلا مرحلة (مسحها)")}</option>
        </select>
      ) : (
        <input id="wf-lc-key" className="wf-input mono" dir="ltr" placeholder="customer" value={config.key ?? ""} onChange={(e) => onChange({ key: e.target.value })} />
      )}
    </Field>
  );
}

export function CreateOrderConfigForm({ config, onChange, tx }: { config: CreateOrderConfig; onChange: (c: CreateOrderConfig) => void; tx: Tx }) {
  return (
    <>
      <div className="wf-row">
        <Field label={tx("Order value", "قيمة الطلب")} htmlFor="wf-ord-v">
          <input id="wf-ord-v" className="wf-input" dir="ltr" placeholder="25 / {{vars.total}}" value={config.value} onChange={(e) => onChange({ ...config, value: e.target.value })} />
        </Field>
        <Field label={tx("Currency", "العملة")} htmlFor="wf-ord-c">
          <input id="wf-ord-c" className="wf-input" dir="ltr" maxLength={3} placeholder="JOD" value={config.currency ?? ""} onChange={(e) => onChange({ ...config, currency: e.target.value.toUpperCase() })} />
        </Field>
      </div>
      <Field label={tx("Note (optional)", "ملاحظة (اختياري)")} htmlFor="wf-ord-n">
        <input id="wf-ord-n" className="wf-input" value={config.note ?? ""} onChange={(e) => onChange({ ...config, note: e.target.value })} />
      </Field>
      <p className="wf-hint">
        {tx("The order is credited to the ad that brought the contact and reported to Meta as a Purchase.", "يُنسب الطلب إلى الإعلان الذي جلب جهة الاتصال ويُبلَّغ إلى Meta كعملية شراء.")}
      </p>
    </>
  );
}

/** update_contact_field: several {field, value} rows, standard and custom fields. */
export function FieldAssignmentsForm({
  fields,
  onChange,
  tx,
}: {
  fields: FieldAssignment[];
  onChange: (f: FieldAssignment[]) => void;
  tx: Tx;
}) {
  const defs = useCustomFieldDefs();
  return (
    <div className="wf-field">
      <span className="wf-label">{tx("Fields to update", "الحقول المراد تحديثها")}</span>
      {fields.map((f, i) => (
        <div className="wf-kv" key={i}>
          <select className="wf-input" aria-label={tx("Field", "الحقل")} value={f.field} onChange={(e) => onChange(fields.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)))}>
            <option value="">{tx("Choose…", "اختر…")}</option>
            <optgroup label={tx("Standard", "أساسية")}>
              {STANDARD_CONTACT_FIELDS.map((k) => (
                <option key={k} value={k}>
                  {tx(...(CONTACT_FIELD_LABEL[k] ?? [k, k]))}
                </option>
              ))}
            </optgroup>
            {defs.length > 0 && (
              <optgroup label={tx("Custom", "مخصصة")}>
                {defs.map((d) => (
                  <option key={d.id} value={`custom:${d.key}`}>
                    {tx(d.label, d.labelAr || d.label)}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <input className="wf-input" aria-label={tx("New value", "القيمة الجديدة")} value={f.value} onChange={(e) => onChange(fields.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
          <button type="button" className="btn icon ghost sm" aria-label={tx("Remove field", "حذف الحقل")} onClick={() => onChange(fields.filter((_, j) => j !== i))}>
            <IconX w={12} />
          </button>
        </div>
      ))}
      <button type="button" className="btn sm" disabled={fields.length >= 20} onClick={() => onChange([...fields, { field: "", value: "" }])}>
        {tx("+ Add field", "+ إضافة حقل")}
      </button>
      <p className="wf-hint">{VAR_HINT(tx)}</p>
    </div>
  );
}

// ── ask a question ───────────────────────────────────────────────────────────

const QUESTION_TYPE_LABEL: Record<AskQuestionConfig["type"], [string, string]> = {
  text: ["Text", "نص"],
  number: ["Number", "رقم"],
  email: ["Email", "بريد إلكتروني"],
  phone: ["Phone number", "رقم هاتف"],
  url: ["Website link", "رابط موقع"],
  choice: ["Multiple choice", "اختيار من متعدد"],
};

export function AskQuestionConfigForm({
  config,
  onChange,
  variables,
  tx,
}: {
  config: AskQuestionConfig;
  onChange: (c: AskQuestionConfig) => void;
  variables: WorkflowVariable[];
  tx: Tx;
}) {
  const defs = useCustomFieldDefs();
  const options = config.options ?? [];
  const hours = config.timeoutMinutes / 60;
  return (
    <>
      <div className="wf-field">
        <span className="wf-label">{tx("Question", "السؤال")}</span>
        <VariableMentionField
          value={config.text}
          onChange={(text) => onChange({ ...config, text })}
          variables={variables}
          placeholder={tx("e.g. What's your email?", "مثال: ما بريدك الإلكتروني؟")}
          hint={tx("Sent in the contact's conversation.", "يُرسل في محادثة جهة الاتصال.")}
          insertLabel={tx("Insert:", "إدراج:")}
        />
      </div>
      <Field label={tx("Answer type", "نوع الإجابة")} htmlFor="wf-aq-type">
        <select
          id="wf-aq-type"
          className="wf-input"
          value={config.type}
          onChange={(e) => {
            const type = e.target.value as AskQuestionConfig["type"];
            onChange({ ...config, type, options: type === "choice" ? (options.length ? options : ["", ""]) : undefined });
          }}
        >
          {QUESTION_TYPES.map((t) => (
            <option key={t} value={t}>
              {tx(...QUESTION_TYPE_LABEL[t])}
            </option>
          ))}
        </select>
      </Field>
      {config.type === "choice" && (
        <div className="wf-field">
          <span className="wf-label">{tx("Options", "الخيارات")}</span>
          {options.map((o, i) => (
            <div className="wf-kv" style={{ gridTemplateColumns: "minmax(0,1fr) auto" }} key={i}>
              <input
                className="wf-input"
                maxLength={MAX_CHOICE_LENGTH}
                aria-label={tx(`Option ${i + 1}`, `الخيار ${i + 1}`)}
                value={o}
                onChange={(e) => onChange({ ...config, options: options.map((x, j) => (j === i ? e.target.value : x)) })}
              />
              <button type="button" className="btn icon ghost sm" aria-label={tx("Remove option", "حذف الخيار")} onClick={() => onChange({ ...config, options: options.filter((_, j) => j !== i) })}>
                <IconX w={12} />
              </button>
            </div>
          ))}
          <button type="button" className="btn sm" disabled={options.length >= MAX_CHOICE_OPTIONS} onClick={() => onChange({ ...config, options: [...options, ""] })}>
            {tx("+ Add option", "+ إضافة خيار")}
          </button>
          <p className="wf-hint">{tx(`Up to ${MAX_CHOICE_OPTIONS} options of ${MAX_CHOICE_LENGTH} characters each.`, `حتى ${MAX_CHOICE_OPTIONS} خيارات، كل خيار ${MAX_CHOICE_LENGTH} حرفًا كحد أقصى.`)}</p>
        </div>
      )}
      {config.type === "number" && (
        <div className="wf-row">
          <Field label={tx("Minimum (optional)", "الحد الأدنى (اختياري)")} htmlFor="wf-aq-min">
            <input id="wf-aq-min" className="wf-input" type="number" value={config.min ?? ""} onChange={(e) => onChange({ ...config, min: e.target.value === "" ? undefined : Number(e.target.value) })} />
          </Field>
          <Field label={tx("Maximum (optional)", "الحد الأقصى (اختياري)")} htmlFor="wf-aq-max">
            <input id="wf-aq-max" className="wf-input" type="number" value={config.max ?? ""} onChange={(e) => onChange({ ...config, max: e.target.value === "" ? undefined : Number(e.target.value) })} />
          </Field>
        </div>
      )}
      <div className="wf-row">
        <Field label={tx("Save the answer to", "حفظ الإجابة في")} htmlFor="wf-aq-kind">
          <select
            id="wf-aq-kind"
            className="wf-input"
            value={config.saveTo?.kind ?? ""}
            onChange={(e) => onChange({ ...config, saveTo: e.target.value ? { kind: e.target.value as "field" | "var", key: "" } : undefined })}
          >
            <option value="">{tx("Don't save", "عدم الحفظ")}</option>
            <option value="field">{tx("A contact field", "حقل في جهة الاتصال")}</option>
            <option value="var">{tx("A variable", "متغير")}</option>
          </select>
        </Field>
        {config.saveTo?.kind === "field" && (
          <Field label={tx("Field", "الحقل")} htmlFor="wf-aq-field">
            <select id="wf-aq-field" className="wf-input" value={config.saveTo.key} onChange={(e) => onChange({ ...config, saveTo: { kind: "field", key: e.target.value } })}>
              <option value="">{tx("Choose…", "اختر…")}</option>
              {STANDARD_CONTACT_FIELDS.filter((k) => k !== "lifecycle").map((k) => (
                <option key={k} value={k}>
                  {tx(...(CONTACT_FIELD_LABEL[k] ?? [k, k]))}
                </option>
              ))}
              {defs.map((d) => (
                <option key={d.id} value={`custom:${d.key}`}>
                  {tx(d.label, d.labelAr || d.label)}
                </option>
              ))}
            </select>
          </Field>
        )}
        {config.saveTo?.kind === "var" && (
          <Field label={tx("Variable name", "اسم المتغير")} htmlFor="wf-aq-var">
            <input id="wf-aq-var" className="wf-input mono" dir="ltr" placeholder="email" value={config.saveTo.key} onChange={(e) => onChange({ ...config, saveTo: { kind: "var", key: e.target.value } })} />
          </Field>
        )}
      </div>
      <Field
        label={tx("Wait for a reply (hours)", "انتظار الرد (بالساعات)")}
        htmlFor="wf-aq-to"
        hint={tx(
          "No reply in time → Timeout lane. An answer that doesn't fit the type → Failure lane. At most 7 days (168 hours).",
          "عدم الرد في الوقت المحدد ← مسار انتهاء المهلة. إجابة لا تطابق النوع ← مسار الفشل. 7 أيام كحد أقصى (168 ساعة).",
        )}
      >
        <input
          id="wf-aq-to"
          className="wf-input"
          type="number"
          min={0.25}
          step={0.25}
          max={MAX_QUESTION_TIMEOUT_MINUTES / 60}
          value={Number.isFinite(hours) ? Number(hours.toFixed(2)) : ""}
          onChange={(e) => onChange({ ...config, timeoutMinutes: e.target.value === "" ? Number.NaN : Math.round(Number(e.target.value) * 60) })}
        />
      </Field>
    </>
  );
}
