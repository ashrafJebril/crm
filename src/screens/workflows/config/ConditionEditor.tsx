// Condition editors shared by the Branch step, workflow exit conditions and
// generic trigger conditions. Mirrors backend/src/workflows/workflow-branch.ts.
import type { Tx } from "@/lib/tx";
import { IconX } from "@/icons";
import {
  BRANCH_OPERATORS,
  CONDITION_CATEGORIES,
  MAX_CONDITIONS,
  STANDARD_CONTACT_FIELDS,
  type BranchCondition,
  type BranchOperator,
  type ConditionCategory,
  type ConditionGroup,
  type PayloadCondition,
} from "../types";
import { CONTACT_FIELD_LABEL, type WorkflowVariable } from "../stepMeta";
import { useCustomFieldDefs, useLifecycleStages } from "./dataSources";

export const OPERATOR_TEXT: Record<BranchOperator, [string, string]> = {
  equals: ["is", "يساوي"],
  not_equals: ["is not", "لا يساوي"],
  contains: ["contains", "يحتوي على"],
  not_contains: ["does not contain", "لا يحتوي على"],
  gt: ["is greater than", "أكبر من"],
  lt: ["is less than", "أصغر من"],
  between: ["is between", "بين"],
  exists: ["has a value", "له قيمة"],
  not_exists: ["is empty", "فارغ"],
  has_any: ["has any of", "يحتوي أيًا من"],
  has_all: ["has all of", "يحتوي جميع"],
  has_none: ["has none of", "لا يحتوي أيًا من"],
  before: ["is before", "قبل"],
  after: ["is after", "بعد"],
};

export const CATEGORY_TEXT: Record<ConditionCategory, [string, string]> = {
  contact_field: ["Contact field", "حقل جهة الاتصال"],
  tag: ["Tags", "الوسوم"],
  lifecycle: ["Lifecycle stage", "مرحلة دورة الحياة"],
  variable: ["Variable / step output", "متغير / ناتج خطوة"],
  assignee: ["Assignee", "المسؤول"],
  last_channel: ["Last channel", "آخر قناة"],
  last_incoming: ["Time since last incoming message", "الوقت منذ آخر رسالة واردة"],
  last_outgoing: ["Time since last outgoing message", "الوقت منذ آخر رسالة صادرة"],
  conversation_status: ["Conversation status", "حالة المحادثة"],
};

export const OPERATORS_BY_CATEGORY: Record<ConditionCategory, BranchOperator[]> = {
  contact_field: ["equals", "not_equals", "contains", "not_contains", "gt", "lt", "between", "before", "after", "exists", "not_exists"],
  tag: ["has_any", "has_all", "has_none", "exists", "not_exists"],
  lifecycle: ["equals", "not_equals", "has_any", "has_none", "exists", "not_exists"],
  variable: [...BRANCH_OPERATORS],
  assignee: ["equals", "not_equals"],
  last_channel: ["equals", "not_equals", "has_any", "has_none"],
  last_incoming: ["gt", "lt", "between", "exists", "not_exists"],
  last_outgoing: ["gt", "lt", "between", "exists", "not_exists"],
  conversation_status: ["equals", "not_equals"],
};

const LIST_OPS: BranchOperator[] = ["has_any", "has_all", "has_none"];
const NO_VALUE_OPS: BranchOperator[] = ["exists", "not_exists"];
const CHANNELS = ["whatsapp", "instagram", "facebook", "telegram", "webchat", "tiktok"];

export function defaultCondition(category: ConditionCategory = "contact_field"): BranchCondition {
  const op = OPERATORS_BY_CATEGORY[category][0];
  const base: BranchCondition = { category, operator: op };
  if (category === "contact_field") base.field = "name";
  if (category === "variable") base.field = "";
  if (LIST_OPS.includes(op)) base.value = [];
  else if (category === "assignee") base.value = "assigned";
  else if (category === "conversation_status") base.value = "open";
  else if (category === "last_incoming" || category === "last_outgoing") {
    base.value = 60;
    base.unit = "minutes";
  } else base.value = "";
  return base;
}

const toList = (s: string) =>
  s
    .split(/[,،]/)
    .map((x) => x.trim())
    .filter(Boolean);

function ConditionRow({
  cond,
  onChange,
  onRemove,
  variables,
  tx,
}: {
  cond: BranchCondition;
  onChange: (c: BranchCondition) => void;
  onRemove: () => void;
  variables: WorkflowVariable[];
  tx: Tx;
}) {
  const defs = useCustomFieldDefs();
  const stages = useLifecycleStages();
  const ops = OPERATORS_BY_CATEGORY[cond.category];
  const isList = LIST_OPS.includes(cond.operator);
  const noValue = NO_VALUE_OPS.includes(cond.operator);
  const listText = Array.isArray(cond.value) ? cond.value.join(", ") : "";

  const setOperator = (operator: BranchOperator) => {
    const next: BranchCondition = { ...cond, operator };
    if (LIST_OPS.includes(operator) && !Array.isArray(cond.value)) next.value = cond.value ? [String(cond.value)] : [];
    if (!LIST_OPS.includes(operator) && Array.isArray(cond.value)) next.value = cond.value[0] ?? "";
    if (operator !== "between") delete next.value2;
    onChange(next);
  };

  const valueInput = (which: "value" | "value2", label: string) => {
    const v = (cond[which] ?? "") as string | number;
    if (cond.category === "lifecycle" && stages.length && !isList) {
      return (
        <select className="wf-input" aria-label={label} value={String(v)} onChange={(e) => onChange({ ...cond, [which]: e.target.value })}>
          <option value="">{tx("Choose a stage…", "اختر مرحلة…")}</option>
          {stages.map((s) => (
            <option key={s.key} value={s.key}>
              {s.name}
            </option>
          ))}
        </select>
      );
    }
    if (cond.category === "last_channel" && !isList) {
      return (
        <select className="wf-input" aria-label={label} value={String(v)} onChange={(e) => onChange({ ...cond, [which]: e.target.value })}>
          <option value="">{tx("Choose a channel…", "اختر قناة…")}</option>
          {CHANNELS.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      );
    }
    const numeric = cond.category === "last_incoming" || cond.category === "last_outgoing";
    const dateLike = cond.operator === "before" || cond.operator === "after";
    return (
      <input
        className="wf-input"
        aria-label={label}
        type={numeric ? "number" : dateLike ? "date" : "text"}
        min={numeric ? 0 : undefined}
        value={String(v)}
        onChange={(e) => onChange({ ...cond, [which]: numeric ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value })}
      />
    );
  };

  return (
    <div className="wf-cond">
      <div className="wf-cond-head">
        <select
          className="wf-input"
          aria-label={tx("Condition type", "نوع الشرط")}
          value={cond.category}
          onChange={(e) => onChange(defaultCondition(e.target.value as ConditionCategory))}
        >
          {CONDITION_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {tx(...CATEGORY_TEXT[c])}
            </option>
          ))}
        </select>
        <button type="button" className="btn icon ghost sm" aria-label={tx("Remove condition", "حذف الشرط")} onClick={onRemove}>
          <IconX w={12} />
        </button>
      </div>

      {cond.category === "contact_field" && (
        <>
          <select
            className="wf-input"
            aria-label={tx("Field", "الحقل")}
            value={cond.field ?? ""}
            onChange={(e) => onChange({ ...cond, field: e.target.value })}
          >
            {STANDARD_CONTACT_FIELDS.map((f) => (
              <option key={f} value={f}>
                {tx(...(CONTACT_FIELD_LABEL[f] ?? [f, f]))}
              </option>
            ))}
            <option value="createdAt">{tx("Created on", "تاريخ الإنشاء")}</option>
            {defs.map((d) => (
              <option key={d.id} value={d.key}>
                {tx(d.label, d.labelAr || d.label)}
              </option>
            ))}
          </select>
        </>
      )}

      {cond.category === "variable" && (
        <>
          <input
            className="wf-input mono"
            dir="ltr"
            list="wf-cond-vars"
            aria-label={tx("Variable path", "مسار المتغير")}
            placeholder="vars.city"
            value={cond.field ?? ""}
            onChange={(e) => onChange({ ...cond, field: e.target.value })}
          />
          <datalist id="wf-cond-vars">
            {variables.map((v) => (
              <option key={v.path} value={v.path}>
                {v.label}
              </option>
            ))}
          </datalist>
        </>
      )}

      {cond.category === "assignee" ? (
        <div className="wf-row">
          <select className="wf-input" aria-label={tx("Operator", "المعامل")} value={cond.operator} onChange={(e) => setOperator(e.target.value as BranchOperator)}>
            {ops.map((o) => (
              <option key={o} value={o}>
                {tx(...OPERATOR_TEXT[o])}
              </option>
            ))}
          </select>
          <select className="wf-input" aria-label={tx("Value", "القيمة")} value={String(cond.value ?? "")} onChange={(e) => onChange({ ...cond, value: e.target.value })}>
            <option value="assigned">{tx("Assigned", "مُسندة")}</option>
            <option value="unassigned">{tx("Unassigned", "غير مُسندة")}</option>
            <option value="online">{tx("Assignee online", "المسؤول متصل")}</option>
            <option value="offline">{tx("Assignee offline", "المسؤول غير متصل")}</option>
          </select>
        </div>
      ) : cond.category === "conversation_status" ? (
        <div className="wf-row">
          <select className="wf-input" aria-label={tx("Operator", "المعامل")} value={cond.operator} onChange={(e) => setOperator(e.target.value as BranchOperator)}>
            {ops.map((o) => (
              <option key={o} value={o}>
                {tx(...OPERATOR_TEXT[o])}
              </option>
            ))}
          </select>
          <select className="wf-input" aria-label={tx("Status", "الحالة")} value={String(cond.value ?? "open")} onChange={(e) => onChange({ ...cond, value: e.target.value })}>
            <option value="open">{tx("Open", "مفتوحة")}</option>
            <option value="closed">{tx("Closed", "مغلقة")}</option>
            <option value="snoozed">{tx("Snoozed", "مؤجلة")}</option>
          </select>
        </div>
      ) : (
        <>
          <select className="wf-input" aria-label={tx("Operator", "المعامل")} value={cond.operator} onChange={(e) => setOperator(e.target.value as BranchOperator)}>
            {ops.map((o) => (
              <option key={o} value={o}>
                {tx(...OPERATOR_TEXT[o])}
              </option>
            ))}
          </select>
          {isList && (
            <input
              className="wf-input"
              aria-label={tx("Values, separated by commas", "القيم مفصولة بفواصل")}
              placeholder={tx("vip, wholesale", "vip، جملة")}
              defaultValue={listText}
              onBlur={(e) => onChange({ ...cond, value: toList(e.target.value) })}
            />
          )}
          {!isList && !noValue && (
            <div className={cond.operator === "between" || cond.category === "last_incoming" || cond.category === "last_outgoing" ? "wf-row" : undefined}>
              {valueInput("value", tx("Value", "القيمة"))}
              {cond.operator === "between" && valueInput("value2", tx("and", "و"))}
              {(cond.category === "last_incoming" || cond.category === "last_outgoing") && cond.operator !== "between" && (
                <select
                  className="wf-input"
                  aria-label={tx("Unit", "الوحدة")}
                  value={cond.unit ?? "minutes"}
                  onChange={(e) => onChange({ ...cond, unit: e.target.value as BranchCondition["unit"] })}
                >
                  <option value="minutes">{tx("minutes", "دقائق")}</option>
                  <option value="hours">{tx("hours", "ساعات")}</option>
                  <option value="days">{tx("days", "أيام")}</option>
                </select>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Editor for a group of live-data conditions (match all / any, ≤10). */
export function ConditionGroupEditor({
  group,
  onChange,
  variables,
  tx,
}: {
  group: ConditionGroup;
  onChange: (g: ConditionGroup) => void;
  variables: WorkflowVariable[];
  tx: Tx;
}) {
  const setAt = (i: number, c: BranchCondition) => onChange({ ...group, conditions: group.conditions.map((x, j) => (j === i ? c : x)) });
  return (
    <div className="wf-cond-group">
      {group.conditions.length > 1 && (
        <div className="wf-field">
          <span className="wf-label">{tx("Match", "المطابقة")}</span>
          <div className="wf-tabs" role="radiogroup" aria-label={tx("Match", "المطابقة")}>
            <button type="button" role="radio" className="wf-tab" aria-checked={group.match === "all"} aria-selected={group.match === "all"} onClick={() => onChange({ ...group, match: "all" })}>
              {tx("All conditions (AND)", "كل الشروط (و)")}
            </button>
            <button type="button" role="radio" className="wf-tab" aria-checked={group.match === "any"} aria-selected={group.match === "any"} onClick={() => onChange({ ...group, match: "any" })}>
              {tx("Any condition (OR)", "أي شرط (أو)")}
            </button>
          </div>
        </div>
      )}
      {group.conditions.map((c, i) => (
        <ConditionRow
          key={i}
          cond={c}
          onChange={(nc) => setAt(i, nc)}
          onRemove={() => onChange({ ...group, conditions: group.conditions.filter((_, j) => j !== i) })}
          variables={variables}
          tx={tx}
        />
      ))}
      <button
        type="button"
        className="btn sm"
        disabled={group.conditions.length >= MAX_CONDITIONS}
        onClick={() => onChange({ ...group, conditions: [...group.conditions, defaultCondition()] })}
      >
        {tx("+ Add condition", "+ إضافة شرط")}
      </button>
      {group.conditions.length >= MAX_CONDITIONS && <p className="wf-hint">{tx(`Up to ${MAX_CONDITIONS} conditions.`, `حتى ${MAX_CONDITIONS} شروط.`)}</p>}
    </div>
  );
}

/** Generic trigger conditions over payload paths (`contact.name`, `message.body`…). */
export function PayloadConditionsEditor({
  conditions,
  match,
  onChange,
  variables,
  tx,
}: {
  conditions: PayloadCondition[];
  match: "all" | "any";
  onChange: (conditions: PayloadCondition[], match: "all" | "any") => void;
  variables: WorkflowVariable[];
  tx: Tx;
}) {
  const ops: BranchOperator[] = ["equals", "not_equals", "contains", "not_contains", "gt", "lt", "exists", "not_exists"];
  const setAt = (i: number, c: PayloadCondition) => onChange(conditions.map((x, j) => (j === i ? c : x)), match);
  const paths = variables.filter((v) => v.path.startsWith("trigger.")).map((v) => ({ ...v, path: v.path.slice("trigger.".length) }));
  return (
    <div className="wf-cond-group">
      {conditions.length > 1 && (
        <div className="wf-tabs" role="radiogroup" aria-label={tx("Match", "المطابقة")}>
          <button type="button" role="radio" className="wf-tab" aria-checked={match === "all"} aria-selected={match === "all"} onClick={() => onChange(conditions, "all")}>
            {tx("All (AND)", "الكل (و)")}
          </button>
          <button type="button" role="radio" className="wf-tab" aria-checked={match === "any"} aria-selected={match === "any"} onClick={() => onChange(conditions, "any")}>
            {tx("Any (OR)", "أي منها (أو)")}
          </button>
        </div>
      )}
      {conditions.map((c, i) => (
        <div className="wf-cond" key={i}>
          <div className="wf-cond-head">
            <input
              className="wf-input mono"
              dir="ltr"
              list="wf-trg-paths"
              aria-label={tx("Field path", "مسار الحقل")}
              placeholder="contact.name"
              value={c.path}
              onChange={(e) => setAt(i, { ...c, path: e.target.value })}
            />
            <button type="button" className="btn icon ghost sm" aria-label={tx("Remove condition", "حذف الشرط")} onClick={() => onChange(conditions.filter((_, j) => j !== i), match)}>
              <IconX w={12} />
            </button>
          </div>
          <div className="wf-row">
            <select className="wf-input" aria-label={tx("Operator", "المعامل")} value={c.operator} onChange={(e) => setAt(i, { ...c, operator: e.target.value as BranchOperator })}>
              {ops.map((o) => (
                <option key={o} value={o}>
                  {tx(...OPERATOR_TEXT[o])}
                </option>
              ))}
            </select>
            {!NO_VALUE_OPS.includes(c.operator) && (
              <input className="wf-input" aria-label={tx("Value", "القيمة")} value={String(c.value ?? "")} onChange={(e) => setAt(i, { ...c, value: e.target.value })} />
            )}
          </div>
        </div>
      ))}
      <datalist id="wf-trg-paths">
        {paths.map((v) => (
          <option key={v.path} value={v.path}>
            {v.label}
          </option>
        ))}
      </datalist>
      <button
        type="button"
        className="btn sm"
        disabled={conditions.length >= MAX_CONDITIONS}
        onClick={() => onChange([...conditions, { path: "", operator: "equals", value: "" }], match)}
      >
        {tx("+ Add filter", "+ إضافة شرط")}
      </button>
    </div>
  );
}
