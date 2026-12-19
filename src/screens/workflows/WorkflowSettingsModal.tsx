import { useState } from "react";
import type { Tx } from "@/lib/tx";
import { Modal } from "@/components/Modal";
import type { ConditionGroup, WorkflowSettings } from "./types";
import type { WorkflowVariable } from "./stepMeta";
import { validateGroup } from "./stepMeta";
import { ConditionGroupEditor } from "./config/ConditionEditor";

/** ⚙ Workflow settings: description, manual stop, once per contact, exit conditions. */
export function WorkflowSettingsModal({
  settings,
  description,
  manualTrigger,
  variables,
  onSave,
  onClose,
  tx,
}: {
  settings: WorkflowSettings;
  description: string;
  /** "Once per contact" doesn't apply to the Manual trigger. */
  manualTrigger: boolean;
  variables: WorkflowVariable[];
  onSave: (s: WorkflowSettings, description: string) => void;
  onClose: () => void;
  tx: Tx;
}) {
  const [draft, setDraft] = useState<WorkflowSettings>(settings);
  const [desc, setDesc] = useState(description);
  const exitOn = !!draft.exitConditions;
  const group: ConditionGroup = draft.exitConditions ?? { match: "any", conditions: [] };
  const error = exitOn ? (group.conditions.length === 0 ? tx("Add at least one exit condition", "أضف شرط خروج واحدًا على الأقل") : validateGroup(group, tx)) : null;

  return (
    <Modal onClose={onClose} label={tx("Workflow settings", "إعدادات الأتمتة")} width={560}>
      <h3 style={{ marginTop: 0 }}>{tx("Workflow settings", "إعدادات الأتمتة")}</h3>
      <div style={{ display: "grid", gap: 16 }}>
        <div className="wf-field">
          <label className="wf-label" htmlFor="wf-set-desc">
            {tx("Description", "الوصف")}
          </label>
          <textarea id="wf-set-desc" className="wf-input" rows={2} maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} />
        </div>
        <label className="wf-check">
          <input type="checkbox" checked={!!draft.allowManualStop} onChange={(e) => setDraft({ ...draft, allowManualStop: e.target.checked })} />
          <span>
            {tx("Let team members stop this workflow for a contact", "السماح للموظفين بإيقاف هذه الأتمتة لجهة اتصال")}
            <span className="wf-hint" style={{ display: "block" }}>
              {tx("Agents see a Stop button for active runs on the contact. Managers can always stop runs.", "يرى الموظفون زر إيقاف للتشغيلات النشطة على جهة الاتصال. يمكن للمدراء الإيقاف دائمًا.")}
            </span>
          </span>
        </label>
        {!manualTrigger && (
          <label className="wf-check">
            <input type="checkbox" checked={!!draft.oncePerContact} onChange={(e) => setDraft({ ...draft, oncePerContact: e.target.checked })} />
            <span>
              {tx("Run only once per contact", "التشغيل مرة واحدة فقط لكل جهة اتصال")}
              <span className="wf-hint" style={{ display: "block" }}>
                {tx("A contact who already went through this workflow never enters it again.", "جهة الاتصال التي مرّت بهذه الأتمتة لا تدخلها مرة أخرى.")}
              </span>
            </span>
          </label>
        )}
        <label className="wf-check">
          <input
            type="checkbox"
            checked={exitOn}
            onChange={(e) => setDraft({ ...draft, exitConditions: e.target.checked ? { match: "any", conditions: [] } : null })}
          />
          <span>
            {tx("Set exit conditions", "تحديد شروط الخروج")}
            <span className="wf-hint" style={{ display: "block" }}>
              {tx(
                "Checked whenever something happens to the contact; when they match, the contact leaves the workflow.",
                "تُفحص كلما حدث شيء لجهة الاتصال؛ وعند تحققها تخرج جهة الاتصال من الأتمتة.",
              )}
            </span>
          </span>
        </label>
        {exitOn && <ConditionGroupEditor group={group} onChange={(g) => setDraft({ ...draft, exitConditions: g })} variables={variables} tx={tx} />}
        {error && <div className="wf-callout warn">{error}</div>}
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20 }}>
        <button type="button" className="btn" onClick={onClose}>
          {tx("Cancel", "إلغاء")}
        </button>
        <button type="button" className="btn primary" disabled={!!error} onClick={() => onSave(draft, desc)}>
          {tx("Save", "حفظ")}
        </button>
      </div>
    </Modal>
  );
}
