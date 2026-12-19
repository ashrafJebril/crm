// Labels, summaries, validation and variables for workflow steps and triggers.
// Validation mirrors the backend's strict rules (backend/src/workflows/
// workflow-steps.ts, workflow-branch.ts, workflow-trigger-match.ts) so the
// builder can explain why Publish is blocked before the server rejects it.
import type { Tx } from "@/lib/tx";
import {
  HTTP_METHODS,
  MAX_BRANCHES,
  MAX_CHOICE_LENGTH,
  MAX_CHOICE_OPTIONS,
  MAX_CONDITIONS,
  MAX_HTTP_HEADERS,
  MAX_JUMPS,
  MAX_MAPPINGS,
  MAX_QUESTION_TIMEOUT_MINUTES,
  MAX_STEPS,
  MAX_WAIT_MS,
  WEEKDAYS,
  type BranchCondition,
  type ConditionGroup,
  type PayloadCondition,
  type WorkflowStep,
  type WorkflowStepGraph,
  type WorkflowStepType,
  type WorkflowTriggerType,
} from "./types";
import { ancestorIds, orderedStepIds } from "./graph";

export type StepGroup = "message" | "ai" | "logic" | "data" | "conversation" | "integration";

interface Meta {
  en: string;
  ar: string;
  descEn: string;
  descAr: string;
}

export const STEP_META: Record<WorkflowStepType, Meta & { group: StepGroup }> = {
  send_whatsapp: {
    group: "message",
    en: "Send a message",
    ar: "إرسال رسالة",
    descEn: "Reply in the contact's conversation, with variables",
    descAr: "أرسل رسالة في محادثة جهة الاتصال مع متغيرات",
  },
  send_whatsapp_template: {
    group: "message",
    en: "Send WhatsApp template",
    ar: "إرسال قالب واتساب",
    descEn: "An approved template; works any time, not just within 24h",
    descAr: "قالب معتمد؛ يعمل في أي وقت وليس خلال 24 ساعة فقط",
  },
  ask_question: {
    group: "message",
    en: "Ask a question",
    ar: "طرح سؤال",
    descEn: "Ask, wait for the reply and save the answer",
    descAr: "اسأل وانتظر الرد واحفظ الإجابة",
  },
  ask_agent: {
    group: "ai",
    en: "Ask AI agent",
    ar: "اسأل وكيل الذكاء",
    descEn: "Have Kewy AI draft, answer or decide",
    descAr: "دع وكيل الذكاء يكتب أو يجيب أو يقرر",
  },
  condition: {
    group: "logic",
    en: "Condition",
    ar: "شرط",
    descEn: "Split into Yes / No by a field value",
    descAr: "قسّم إلى نعم / لا حسب قيمة حقل",
  },
  branch: {
    group: "logic",
    en: "Branch",
    ar: "تفرّع متعدد",
    descEn: "Up to 9 paths by live contact and conversation data",
    descAr: "حتى 9 مسارات حسب بيانات جهة الاتصال والمحادثة الحالية",
  },
  ai_condition: {
    group: "ai",
    en: "AI condition",
    ar: "شرط بالذكاء الاصطناعي",
    descEn: "Split by a yes/no question to the AI",
    descAr: "قسّم حسب سؤال نعم/لا لوكيل الذكاء",
  },
  delay: {
    group: "logic",
    en: "Wait",
    ar: "انتظار",
    descEn: "Wait seconds, minutes, hours or days (up to 7 days)",
    descAr: "انتظر ثوانيَ أو دقائق أو ساعات أو أيامًا (حتى 7 أيام)",
  },
  date_time: {
    group: "logic",
    en: "Date & time",
    ar: "التاريخ والوقت",
    descEn: "Continue inside business hours or a date range",
    descAr: "تابع إذا كان الوقت ضمن ساعات العمل أو فترة محددة",
  },
  jump_to: {
    group: "logic",
    en: "Jump to",
    ar: "انتقال إلى خطوة",
    descEn: "Go back to an earlier step (up to 10 times)",
    descAr: "ارجع إلى خطوة سابقة (حتى 10 مرات)",
  },
  trigger_workflow: {
    group: "logic",
    en: "Trigger another workflow",
    ar: "تشغيل أتمتة أخرى",
    descEn: "Start a workflow that has the Manual trigger",
    descAr: "ابدأ أتمتة مُشغّلها «يدوي»",
  },
  update_data: {
    group: "data",
    en: "Update CRM data",
    ar: "تحديث بيانات العميل",
    descEn: "Tag, move a ticket stage, edit contact fields",
    descAr: "وسم، نقل مرحلة تذكرة، تعديل حقول جهة الاتصال",
  },
  update_lifecycle: {
    group: "data",
    en: "Update lifecycle stage",
    ar: "تحديث مرحلة دورة الحياة",
    descEn: "Move the contact to a lifecycle stage",
    descAr: "انقل جهة الاتصال إلى مرحلة في دورة الحياة",
  },
  create_order: {
    group: "data",
    en: "Record an order",
    ar: "تسجيل طلب",
    descEn: "Create an order for the contact (counts as a sale)",
    descAr: "أنشئ طلبًا لجهة الاتصال (يُحتسب كعملية بيع)",
  },
  notify_staff: {
    group: "message",
    en: "Notify the team",
    ar: "تنبيه الفريق",
    descEn: "An in-app notification to staff",
    descAr: "تنبيه داخل التطبيق للفريق",
  },
  assign: {
    group: "conversation",
    en: "Assign conversation",
    ar: "إسناد المحادثة",
    descEn: "To a person, a team (round robin), the AI, or unassign",
    descAr: "إلى موظف أو فريق (بالتناوب) أو الذكاء الاصطناعي، أو إلغاء الإسناد",
  },
  open_conversation: {
    group: "conversation",
    en: "Open conversation",
    ar: "فتح المحادثة",
    descEn: "Open (or reopen) the contact's conversation",
    descAr: "افتح محادثة جهة الاتصال أو أعد فتحها",
  },
  close_conversation: {
    group: "conversation",
    en: "Close conversation",
    ar: "إغلاق المحادثة",
    descEn: "Close it with an optional category and summary",
    descAr: "أغلقها مع تصنيف وملخص اختياريين",
  },
  add_comment: {
    group: "conversation",
    en: "Add internal note",
    ar: "إضافة ملاحظة داخلية",
    descEn: "A note for the team, with variables and @mentions",
    descAr: "ملاحظة للفريق مع متغيرات وإشارات @",
  },
  http_request: {
    group: "integration",
    en: "HTTP request",
    ar: "طلب HTTP",
    descEn: "Call an external API and save parts of the response",
    descAr: "استدعِ واجهة خارجية واحفظ أجزاءً من الرد",
  },
  send_capi_event: {
    group: "integration",
    en: "Send Conversions API event",
    ar: "إرسال حدث Conversions API",
    descEn: "Report a Purchase or Lead to Meta",
    descAr: "أبلغ Meta بعملية شراء أو عميل محتمل",
  },
};

export const GROUP_LABEL: Record<StepGroup, [string, string]> = {
  message: ["Message", "رسالة"],
  ai: ["AI", "ذكاء اصطناعي"],
  logic: ["Logic", "منطق"],
  data: ["CRM data", "بيانات العميل"],
  conversation: ["Conversation", "المحادثة"],
  integration: ["Integration", "تكامل"],
};

/** Step picker sections, in display order. */
export const PICKER_SECTIONS: Array<{ label: [string, string]; types: WorkflowStepType[] }> = [
  { label: ["Messages", "الرسائل"], types: ["send_whatsapp", "send_whatsapp_template", "ask_question"] },
  { label: ["AI", "الذكاء الاصطناعي"], types: ["ask_agent", "ai_condition"] },
  { label: ["Conversation", "المحادثة"], types: ["assign", "open_conversation", "close_conversation", "add_comment"] },
  { label: ["Logic", "المنطق"], types: ["branch", "condition", "date_time", "delay", "jump_to", "trigger_workflow"] },
  { label: ["CRM data", "بيانات العميل"], types: ["update_data", "update_lifecycle", "create_order"] },
  { label: ["Integrations", "التكاملات"], types: ["http_request", "send_capi_event"] },
];

export const TRIGGER_META: Record<WorkflowTriggerType, Meta> = {
  contact_created: {
    en: "New contact",
    ar: "جهة اتصال جديدة",
    descEn: "Runs once for every contact created in this workspace.",
    descAr: "يعمل مرة لكل جهة اتصال تُنشأ في مساحة العمل.",
  },
  message_received: {
    en: "Message received",
    ar: "رسالة واردة",
    descEn: "Runs for every inbound customer message.",
    descAr: "يعمل مع كل رسالة واردة من العميل.",
  },
  ticket_created: {
    en: "Ticket created",
    ar: "تذكرة جديدة",
    descEn: "Runs when a ticket is opened in any pipeline.",
    descAr: "يعمل عند فتح تذكرة في أي مسار.",
  },
  ticket_stage_changed: {
    en: "Ticket stage changed",
    ar: "تغيّر مرحلة التذكرة",
    descEn: "Runs when a ticket moves to another stage.",
    descAr: "يعمل عند انتقال التذكرة إلى مرحلة أخرى.",
  },
  schedule: {
    en: "Schedule",
    ar: "جدولة",
    descEn: "Runs on a repeating schedule.",
    descAr: "يعمل وفق جدول متكرر.",
  },
  webhook: {
    en: "Webhook",
    ar: "ويبهوك",
    descEn: "Runs when another system calls this workflow's URL.",
    descAr: "يعمل عندما يستدعي نظام آخر رابط هذه الأتمتة.",
  },
  appointment_completed: {
    en: "Appointment completed",
    ar: "اكتمال الموعد",
    descEn: "Runs when an appointment is marked completed in the Calendar.",
    descAr: "يعمل عند تعليم الموعد كمكتمل في التقويم.",
  },
  sale_completed: {
    en: "Sale completed (HJZ)",
    ar: "اكتمال عملية بيع (HJZ)",
    descEn: "Runs when a sale is fully paid in HJZ, for customers who are in the CRM.",
    descAr: "يعمل عند دفع عملية بيع بالكامل في HJZ، للعملاء الموجودين في النظام.",
  },
  // SP-24 lifecycle events.
  appointment_confirmed: {
    en: "Booking confirmed",
    ar: "تأكيد الحجز",
    descEn: "Runs when a booking is confirmed (once per booking time).",
    descAr: "يعمل عند تأكيد الحجز (مرة لكل موعد).",
  },
  appointment_cancelled: {
    en: "Booking cancelled",
    ar: "إلغاء الحجز",
    descEn: "Runs when a booking is cancelled.",
    descAr: "يعمل عند إلغاء الحجز.",
  },
  ticket_resolved: {
    en: "Ticket resolved",
    ar: "حل التذكرة",
    descEn: "Runs when a ticket moves into a won final stage.",
    descAr: "يعمل عند انتقال التذكرة إلى مرحلة نهائية ناجحة.",
  },
  // System workflows only (Automatic messages); never offered in the builder.
  appointment_reminder_due: {
    en: "Booking reminder",
    ar: "تذكير بالحجز",
    descEn: "Runs before a booking starts. Managed in Automatic messages.",
    descAr: "يعمل قبل بدء الحجز. يُدار من الرسائل التلقائية.",
  },
  // respond.io parity triggers.
  conversation_opened: {
    en: "Conversation opened",
    ar: "فتح محادثة",
    descEn: "Runs when a conversation is opened or reopened.",
    descAr: "يعمل عند فتح محادثة أو إعادة فتحها.",
  },
  conversation_closed: {
    en: "Conversation closed",
    ar: "إغلاق محادثة",
    descEn: "Runs when a conversation is closed, with its closing category.",
    descAr: "يعمل عند إغلاق محادثة، مع تصنيف الإغلاق.",
  },
  contact_tag_updated: {
    en: "Contact tag updated",
    ar: "تحديث وسم جهة الاتصال",
    descEn: "Runs when a tag is added to or removed from a contact.",
    descAr: "يعمل عند إضافة وسم إلى جهة اتصال أو إزالته منها.",
  },
  contact_field_updated: {
    en: "Contact field updated",
    ar: "تحديث حقل جهة الاتصال",
    descEn: "Runs when a contact field (standard or custom) changes.",
    descAr: "يعمل عند تغيّر حقل في جهة الاتصال (أساسي أو مخصص).",
  },
  lifecycle_updated: {
    en: "Lifecycle stage updated",
    ar: "تحديث مرحلة دورة الحياة",
    descEn: "Runs when a contact moves to another lifecycle stage.",
    descAr: "يعمل عند انتقال جهة الاتصال إلى مرحلة أخرى في دورة الحياة.",
  },
  click_to_chat_ad: {
    en: "Click-to-chat ad",
    ar: "إعلان «انقر للمراسلة»",
    descEn: "Runs when someone messages you from a Meta ad.",
    descAr: "يعمل عندما يراسلك شخص من إعلان على Meta.",
  },
  order_created: {
    en: "Order created",
    ar: "إنشاء طلب",
    descEn: "Runs when an order is recorded for a contact.",
    descAr: "يعمل عند تسجيل طلب لجهة اتصال.",
  },
  manual: {
    en: "Manual",
    ar: "يدوي",
    descEn: "Started only by another workflow, the API or the AI.",
    descAr: "يبدأ فقط من أتمتة أخرى أو عبر الـAPI أو الذكاء الاصطناعي.",
  },
  shortcut: {
    en: "Inbox shortcut",
    ar: "اختصار من صندوق الوارد",
    descEn: "An agent runs it on a conversation from the Inbox.",
    descAr: "يشغّلها الموظف على محادثة من صندوق الوارد.",
  },
};

export const TRIGGER_ORDER: WorkflowTriggerType[] = [
  "conversation_opened",
  "conversation_closed",
  "message_received",
  "contact_created",
  "contact_tag_updated",
  "contact_field_updated",
  "lifecycle_updated",
  "click_to_chat_ad",
  "order_created",
  "ticket_created",
  "ticket_stage_changed",
  "appointment_confirmed",
  "appointment_cancelled",
  "appointment_completed",
  "ticket_resolved",
  "sale_completed",
  "schedule",
  "webhook",
  "manual",
  "shortcut",
];

/**
 * Triggers that carry no conversation, so a plain message may have nowhere
 * to go. (The template step looks up the contact's WhatsApp chat itself.)
 */
export const NO_CONVERSATION_TRIGGERS: WorkflowTriggerType[] = [
  "contact_created",
  "schedule",
  "webhook",
  "appointment_completed",
  "sale_completed",
  "appointment_confirmed",
  "appointment_cancelled",
  "appointment_reminder_due",
  "contact_tag_updated",
  "contact_field_updated",
];

export interface WorkflowVariable {
  path: string;
  label: string;
}

type V = { path: string; label: [string, string] };
const CONTACT_NAME: V = { path: "trigger.contact.name", label: ["Contact name", "اسم جهة الاتصال"] };
const CONTACT_FIRST: V = { path: "trigger.contact.firstName", label: ["Contact first name", "الاسم الأول لجهة الاتصال"] };
const CONTACT_PHONE: V = { path: "trigger.contact.phone", label: ["Contact phone", "هاتف جهة الاتصال"] };
const CHANNEL: V = { path: "trigger.conversation.channel", label: ["Channel", "القناة"] };
const APPOINTMENT_VARS: V[] = [
  CONTACT_NAME,
  CONTACT_FIRST,
  { path: "trigger.appointment.service", label: ["Service", "الخدمة"] },
  { path: "trigger.appointment.serviceAr", label: ["Service (Arabic)", "الخدمة (عربي)"] },
  { path: "trigger.appointment.dateTextEn", label: ["Date (English)", "التاريخ (إنجليزي)"] },
  { path: "trigger.appointment.dateTextAr", label: ["Date (Arabic)", "التاريخ (عربي)"] },
  { path: "trigger.appointment.timeTextEn", label: ["Time (English)", "الوقت (إنجليزي)"] },
  { path: "trigger.appointment.timeTextAr", label: ["Time (Arabic)", "الوقت (عربي)"] },
];

const TRIGGER_VARIABLES: Record<WorkflowTriggerType, V[]> = {
  contact_created: [CONTACT_NAME, CONTACT_PHONE, { path: "trigger.contact.lifecycle", label: ["Contact lifecycle", "دورة حياة جهة الاتصال"] }],
  message_received: [CONTACT_NAME, { path: "trigger.message.body", label: ["Message body", "نص الرسالة"] }, CHANNEL],
  ticket_created: [
    { path: "trigger.ticket.title", label: ["Ticket title", "عنوان التذكرة"] },
    { path: "trigger.ticket.number", label: ["Ticket number", "رقم التذكرة"] },
  ],
  ticket_stage_changed: [
    { path: "trigger.ticket.title", label: ["Ticket title", "عنوان التذكرة"] },
    { path: "trigger.ticket.stageId", label: ["New stage id", "معرّف المرحلة الجديدة"] },
  ],
  appointment_completed: [
    CONTACT_NAME,
    { path: "trigger.appointment.service", label: ["Service", "الخدمة"] },
    { path: "trigger.appointment.serviceAr", label: ["Service (Arabic)", "الخدمة (عربي)"] },
  ],
  sale_completed: [
    CONTACT_NAME,
    { path: "trigger.sale.receiptNumber", label: ["Receipt number", "رقم الإيصال"] },
    { path: "trigger.sale.itemsText", label: ["Items", "الأصناف"] },
    { path: "trigger.sale.total", label: ["Total", "الإجمالي"] },
    { path: "trigger.sale.paid", label: ["Amount paid", "المبلغ المدفوع"] },
    { path: "trigger.sale.currency", label: ["Currency", "العملة"] },
    { path: "trigger.sale.branch", label: ["Branch", "الفرع"] },
  ],
  appointment_confirmed: APPOINTMENT_VARS,
  appointment_cancelled: APPOINTMENT_VARS,
  appointment_reminder_due: APPOINTMENT_VARS,
  ticket_resolved: [
    { path: "trigger.ticket.title", label: ["Ticket title", "عنوان التذكرة"] },
    { path: "trigger.ticket.number", label: ["Ticket number", "رقم التذكرة"] },
    CONTACT_NAME,
    CONTACT_FIRST,
  ],
  schedule: [],
  webhook: [],
  conversation_opened: [
    CONTACT_NAME,
    CHANNEL,
    { path: "trigger.source", label: ["Opened by", "مصدر الفتح"] },
    { path: "trigger.firstMessage", label: ["First message", "أول رسالة"] },
  ],
  conversation_closed: [
    CONTACT_NAME,
    CHANNEL,
    { path: "trigger.category", label: ["Closing category", "تصنيف الإغلاق"] },
    { path: "trigger.summary", label: ["Closing summary", "ملخص الإغلاق"] },
  ],
  contact_tag_updated: [
    CONTACT_NAME,
    { path: "trigger.tag", label: ["Tag", "الوسم"] },
    { path: "trigger.action", label: ["Added or removed", "إضافة أو إزالة"] },
  ],
  contact_field_updated: [
    CONTACT_NAME,
    { path: "trigger.field", label: ["Field", "الحقل"] },
    { path: "trigger.value", label: ["New value", "القيمة الجديدة"] },
    { path: "trigger.oldValue", label: ["Old value", "القيمة السابقة"] },
  ],
  lifecycle_updated: [
    CONTACT_NAME,
    { path: "trigger.from", label: ["Previous stage", "المرحلة السابقة"] },
    { path: "trigger.to", label: ["New stage", "المرحلة الجديدة"] },
  ],
  click_to_chat_ad: [
    CONTACT_NAME,
    { path: "trigger.ad.name", label: ["Ad name", "اسم الإعلان"] },
    { path: "trigger.ad.campaignName", label: ["Campaign name", "اسم الحملة"] },
    { path: "trigger.ad.headline", label: ["Ad headline", "عنوان الإعلان"] },
    { path: "trigger.ad.firstMessage", label: ["First message", "أول رسالة"] },
  ],
  order_created: [
    CONTACT_NAME,
    { path: "trigger.order.publicId", label: ["Order number", "رقم الطلب"] },
    { path: "trigger.order.value", label: ["Order value", "قيمة الطلب"] },
    { path: "trigger.order.currency", label: ["Currency", "العملة"] },
  ],
  manual: [CONTACT_NAME],
  shortcut: [CONTACT_NAME, CHANNEL],
};

/** Run variables a step produces (available to every step after it). */
function stepOutputs(step: WorkflowStep, n: number, tx: Tx): WorkflowVariable[] {
  const out: WorkflowVariable[] = [];
  if (step.type === "ask_agent") out.push({ path: `steps.${step.id}.answer`, label: tx(`AI answer (step ${n})`, `إجابة الذكاء (الخطوة ${n})`) });
  if (step.type === "ask_question") {
    out.push({ path: `steps.${step.id}.answer`, label: tx(`Answer (step ${n})`, `الإجابة (الخطوة ${n})`) });
    const save = step.config.saveTo;
    if (save?.kind === "var" && save.key.trim()) out.push({ path: `vars.${save.key.trim()}`, label: tx(`Variable: ${save.key.trim()}`, `متغير: ${save.key.trim()}`) });
  }
  if (step.type === "http_request") {
    out.push({ path: `steps.${step.id}.status`, label: tx(`HTTP status (step ${n})`, `حالة HTTP (الخطوة ${n})`) });
    const s = step.config.saveStatusAs?.trim();
    if (s) out.push({ path: `vars.${s}`, label: tx(`Variable: ${s}`, `متغير: ${s}`) });
    for (const m of step.config.mappings ?? []) {
      const v = m.var?.trim();
      if (v) out.push({ path: `vars.${v}`, label: tx(`Variable: ${v}`, `متغير: ${v}`) });
    }
  }
  return out;
}

function triggerVariables(triggerType: WorkflowTriggerType, tx: Tx, triggerConfig?: Record<string, unknown>): WorkflowVariable[] {
  const vars = (TRIGGER_VARIABLES[triggerType] ?? []).map((v) => ({ path: v.path, label: tx(v.label[0], v.label[1]) }));
  if (triggerType === "webhook" && Array.isArray(triggerConfig?.variables)) {
    for (const m of triggerConfig!.variables as Array<{ var?: string }>) {
      const v = m?.var?.trim();
      if (v) vars.push({ path: `vars.${v}`, label: tx(`Variable: ${v}`, `متغير: ${v}`) });
    }
  }
  return vars;
}

const dedupe = (vars: WorkflowVariable[]) => {
  const seen = new Set<string>();
  return vars.filter((v) => (seen.has(v.path) ? false : (seen.add(v.path), true)));
};

/**
 * Variables a step can use: the trigger's fields plus the outputs (AI answers,
 * question answers, HTTP mappings) of every step that runs before it.
 */
export function variablesFor(
  triggerType: WorkflowTriggerType,
  graph: WorkflowStepGraph,
  stepId: string | null,
  tx: Tx,
  triggerConfig?: Record<string, unknown>,
): WorkflowVariable[] {
  const vars = triggerVariables(triggerType, tx, triggerConfig);
  if (!stepId) return vars;
  const order = orderedStepIds(graph);
  for (const id of ancestorIds(graph, stepId)) {
    const step = graph.steps[id];
    if (step) vars.push(...stepOutputs(step, order.indexOf(id) + 1, tx));
  }
  return dedupe(vars);
}

/** Every variable the workflow defines (for chip labels anywhere on the canvas). */
export function allVariables(
  triggerType: WorkflowTriggerType,
  graph: WorkflowStepGraph,
  tx: Tx,
  triggerConfig?: Record<string, unknown>,
): WorkflowVariable[] {
  const vars = triggerVariables(triggerType, tx, triggerConfig);
  orderedStepIds(graph).forEach((id, i) => vars.push(...stepOutputs(graph.steps[id], i + 1, tx)));
  return dedupe(vars);
}

const TOKEN = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

export type TemplatePart = { kind: "text"; text: string } | { kind: "var"; path: string };

export function splitTemplate(template: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let last = 0;
  for (const m of template.matchAll(TOKEN)) {
    if (m.index! > last) parts.push({ kind: "text", text: template.slice(last, m.index) });
    parts.push({ kind: "var", path: m[1] });
    last = m.index! + m[0].length;
  }
  if (last < template.length) parts.push({ kind: "text", text: template.slice(last) });
  return parts;
}

const SAMPLE_VALUES: Record<string, string> = {
  "trigger.contact.name": "Lina",
  "trigger.contact.phone": "+962 79 123 4567",
  "trigger.contact.lifecycle": "lead",
  "trigger.message.body": "Hi, is this still available?",
  "trigger.conversation.channel": "whatsapp",
  "trigger.ticket.title": "Order #1042 not delivered",
  "trigger.ticket.number": "1042",
  "trigger.appointment.service": "Haircut",
  "trigger.appointment.serviceAr": "قص شعر",
  "trigger.sale.receiptNumber": "SAL-1042",
  "trigger.sale.itemsText": "Haircut ×1 (15.00) · Beard trim ×1 (10.00)",
  "trigger.sale.total": "25.00",
  "trigger.sale.paid": "25.00",
  "trigger.sale.currency": "JOD",
  "trigger.sale.branch": "Abdoun",
  "trigger.order.value": "25.00",
  "trigger.order.publicId": "ORD-1042",
  "trigger.ad.name": "Summer offer",
};

/** Fills a message template with sample values for the WhatsApp preview. */
export function renderSample(template: string): string {
  return template.replace(TOKEN, (_m, path: string) => {
    if (SAMPLE_VALUES[path]) return SAMPLE_VALUES[path];
    if (/^steps\.[^.]+\.answer$/.test(path)) return "Yes, they asked for a quote.";
    return `[${path}]`;
  });
}

export interface SummaryCtx {
  tx: Tx;
  variableLabel: (path: string) => string;
  stageLabel: (id: string) => string | undefined;
  /** Optional lookups for richer summaries. */
  userLabel?: (id: string) => string | undefined;
  workflowLabel?: (id: string) => string | undefined;
  stepLabel?: (id: string) => string | undefined;
  lifecycleLabel?: (key: string) => string | undefined;
}

export const CONTACT_FIELD_LABEL: Record<string, [string, string]> = {
  name: ["Name", "الاسم"],
  firstName: ["First name", "الاسم الأول"],
  lastName: ["Last name", "اسم العائلة"],
  email: ["Email", "البريد الإلكتروني"],
  phone: ["Phone", "الهاتف"],
  industry: ["Industry", "القطاع"],
  lifecycle: ["Lifecycle", "دورة الحياة"],
  source: ["Source", "المصدر"],
  value: ["Value", "القيمة"],
};

const OPERATOR_LABEL: Record<string, [string, string]> = {
  equals: ["equals", "يساوي"],
  not_equals: ["does not equal", "لا يساوي"],
  contains: ["contains", "يحتوي على"],
  not_contains: ["does not contain", "لا يحتوي على"],
};

const UNIT_LABEL: Record<string, [string, string, string]> = {
  seconds: ["second", "seconds", "ثانية"],
  minutes: ["minute", "minutes", "دقيقة"],
  hours: ["hour", "hours", "ساعة"],
  days: ["day", "days", "يوم"],
};

const DELAY_MS: Record<string, number> = { seconds: 1000, minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

function clip(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

const fieldLabel = (field: string, tx: Tx) => {
  const f = CONTACT_FIELD_LABEL[field];
  return f ? tx(f[0], f[1]) : field.replace(/^custom:/, "");
};

function fieldAssignments(c: Extract<WorkflowStep, { type: "update_data" }>["config"]): Array<{ field: string; value: string }> {
  if (c.operation !== "update_contact_field") return [];
  if (Array.isArray(c.fields)) return c.fields;
  return [{ field: c.field ?? "", value: c.value ?? "" }];
}

/** One-line, human description of what a step does. May contain {{variable}} tokens. */
export function summarizeStep(step: WorkflowStep, ctx: SummaryCtx): string {
  const { tx } = ctx;
  const notSet = tx("Not set up yet", "لم يُضبط بعد");
  switch (step.type) {
    case "condition": {
      const { field, operator, value } = step.config;
      if (!field) return notSet;
      const op = OPERATOR_LABEL[operator] ?? [operator, operator];
      return `${ctx.variableLabel(field)} ${tx(op[0], op[1])} “${value}”`;
    }
    case "ai_condition":
    case "ask_agent":
      return step.config.prompt.trim() ? clip(step.config.prompt) : notSet;
    case "send_whatsapp":
      return step.config.message.trim() ? clip(step.config.message) : tx("No message yet", "لا توجد رسالة بعد");
    case "send_whatsapp_template":
      return step.config.name
        ? tx(`Template “${step.config.name}”`, `القالب «${step.config.name}»`)
        : tx("No template picked yet", "لم يُختر قالب بعد");
    case "delay": {
      const u = UNIT_LABEL[step.config.unit] ?? [step.config.unit, step.config.unit, step.config.unit];
      const unit = tx(step.config.amount === 1 ? u[0] : u[1], u[2]);
      return tx(`Wait ${step.config.amount} ${unit}`, `انتظر ${step.config.amount} ${unit}`);
    }
    case "update_data": {
      const c = step.config;
      if (c.operation === "add_tag") return c.tag ? tx(`Add tag “${c.tag}”`, `إضافة وسم “${c.tag}”`) : notSet;
      if (c.operation === "remove_tag") return c.tag ? tx(`Remove tag “${c.tag}”`, `إزالة وسم “${c.tag}”`) : notSet;
      if (c.operation === "move_ticket_stage") {
        if (!c.stageId) return notSet;
        const stage = ctx.stageLabel(c.stageId) ?? c.stageId;
        return tx(`Move ticket to ${stage}`, `نقل التذكرة إلى ${stage}`);
      }
      const list = fieldAssignments(c).filter((f) => f.field);
      if (!list.length) return notSet;
      if (list.length > 1) return tx(`Update ${list.length} fields`, `تحديث ${list.length} حقول`);
      const f = CONTACT_FIELD_LABEL[list[0].field] ?? [list[0].field.replace(/^custom:/, ""), list[0].field.replace(/^custom:/, "")];
      return tx(`Set ${f[0]} to “${list[0].value}”`, `تعيين ${f[1]} إلى “${list[0].value}”`);
    }
    case "notify_staff":
      return tx("Notify the team", "تنبيه الفريق");
    case "branch": {
      const n = step.config.branches?.length ?? 0;
      if (!n) return notSet;
      return n === 1 ? tx("1 branch + Else", "مسار واحد + غير ذلك") : tx(`${n} branches + Else`, `${n} مسارات + غير ذلك`);
    }
    case "assign": {
      const c = step.config;
      if (c.target === "ai") return tx("Assign to the AI agent", "إسناد إلى وكيل الذكاء");
      if (c.target === "unassign") return tx("Unassign", "إلغاء الإسناد");
      if (c.target === "user") {
        if (!c.userId) return notSet;
        const who = ctx.userLabel?.(c.userId) ?? c.userId;
        return tx(`Assign to ${who}`, `إسناد إلى ${who}`);
      }
      const mode = c.mode === "least_open" ? tx("least busy", "الأقل انشغالًا") : tx("round robin", "بالتناوب");
      if (c.target === "team") return c.teamId ? tx(`Assign in team (${mode})`, `إسناد داخل الفريق (${mode})`) : notSet;
      return tx(`Assign in workspace (${mode})`, `إسناد داخل مساحة العمل (${mode})`);
    }
    case "open_conversation":
      return tx("Open the conversation", "فتح المحادثة");
    case "close_conversation":
      return step.config.categoryName?.trim()
        ? tx(`Close as “${step.config.categoryName}”`, `إغلاق بتصنيف «${step.config.categoryName}»`)
        : tx("Close the conversation", "إغلاق المحادثة");
    case "add_comment":
      return step.config.text.trim() ? clip(step.config.text) : notSet;
    case "jump_to": {
      if (!step.config.stepId) return notSet;
      const target = ctx.stepLabel?.(step.config.stepId) ?? step.config.stepId;
      return tx(`Go to “${target}” (up to ${step.config.maxJumps}×)`, `انتقال إلى «${target}» (حتى ${step.config.maxJumps} مرات)`);
    }
    case "trigger_workflow": {
      if (!step.config.workflowId) return notSet;
      const name = ctx.workflowLabel?.(step.config.workflowId) ?? step.config.workflowId;
      return tx(`Start “${name}”`, `تشغيل «${name}»`);
    }
    case "date_time": {
      const c = step.config;
      if (c.mode === "date_range") {
        return c.from && c.to ? tx(`Between ${c.from.replace("T", " ")} and ${c.to.replace("T", " ")}`, `بين ${c.from.replace("T", " ")} و${c.to.replace("T", " ")}`) : notSet;
      }
      const days = WEEKDAYS.filter((d) => (c.hours?.[d] ?? []).length > 0).length;
      return days ? tx(`Business hours · ${days} days · ${c.timezone}`, `ساعات العمل · ${days} أيام · ${c.timezone}`) : notSet;
    }
    case "http_request":
      return step.config.url.trim() ? `${step.config.method} ${clip(step.config.url, 60)}` : notSet;
    case "update_lifecycle": {
      const key = step.config.key;
      if (key === null) return tx("Clear the lifecycle stage", "مسح مرحلة دورة الحياة");
      if (!key.trim()) return notSet;
      const name = ctx.lifecycleLabel?.(key) ?? key;
      return tx(`Move to “${name}”`, `نقل إلى «${name}»`);
    }
    case "send_capi_event": {
      const c = step.config;
      if (c.eventName === "Lead") return tx("Send Lead to Meta", "إرسال حدث عميل محتمل إلى Meta");
      return c.value?.trim()
        ? tx(`Send Purchase · ${c.value} ${c.currency ?? ""}`.trim(), `إرسال عملية شراء · ${c.value} ${c.currency ?? ""}`.trim())
        : notSet;
    }
    case "create_order":
      return step.config.value.trim()
        ? tx(`Order of ${step.config.value} ${step.config.currency ?? ""}`.trim(), `طلب بقيمة ${step.config.value} ${step.config.currency ?? ""}`.trim())
        : notSet;
    case "ask_question":
      return step.config.text.trim() ? clip(step.config.text) : notSet;
  }
}

const listOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : []);

const SOURCE_LABEL: Record<string, [string, string]> = {
  contact: ["Contact", "جهة الاتصال"],
  user: ["Team member", "موظف"],
  workflow: ["Workflow", "أتمتة"],
  api: ["API", "API"],
  ad: ["Click-to-chat ad", "إعلان"],
  widget: ["Website widget", "أداة الموقع"],
  ai: ["AI agent", "وكيل الذكاء"],
  auto_close: ["Auto-close", "إغلاق تلقائي"],
};

export function summarizeTrigger(type: WorkflowTriggerType, config: Record<string, unknown>, ctx: SummaryCtx): string {
  const { tx } = ctx;
  const extra = listOf((config.conditions as PayloadCondition[] | undefined)?.map((c) => c.path)).length;
  const withConds = (s: string) => (extra ? `${s} · ${tx(`${extra} conditions`, `${extra} شروط`)}` : s);
  const names = (v: unknown, labels?: Record<string, [string, string]>) =>
    listOf(v)
      .map((x) => (labels?.[x] ? tx(labels[x][0], labels[x][1]) : x))
      .join(tx(", ", "، "));
  switch (type) {
    case "contact_created":
      return withConds(tx("Any source", "أي مصدر"));
    case "message_received": {
      const ch = names(config.channels);
      const kw = names(config.keywords);
      if (kw) return withConds(tx(`Contains “${kw}”`, `يحتوي على «${kw}»`));
      return withConds(ch || tx("Any channel", "أي قناة"));
    }
    case "ticket_created":
      return withConds(tx("Any pipeline", "أي مسار"));
    case "ticket_stage_changed": {
      const id = config.stageId as string | undefined;
      if (!id) return withConds(tx("Any stage", "أي مرحلة"));
      const stage = ctx.stageLabel(id) ?? id;
      return withConds(tx(`Into ${stage}`, `إلى ${stage}`));
    }
    case "schedule": {
      const cron = (config.cron as string | undefined)?.trim();
      if (!cron) return tx("No schedule yet", "لا يوجد جدول بعد");
      return `${cron} · ${(config.timezone as string | undefined) || "Asia/Riyadh"}`;
    }
    case "webhook":
      return withConds(tx("When your system calls the URL", "عند استدعاء نظامك للرابط"));
    case "appointment_completed":
    case "appointment_confirmed":
    case "appointment_cancelled":
      return withConds(tx("Any service", "أي خدمة"));
    case "sale_completed":
      return withConds(tx("Paid sales from HJZ", "المبيعات المدفوعة من HJZ"));
    case "appointment_reminder_due":
      return tx("Before each booking", "قبل كل حجز");
    case "ticket_resolved":
      return withConds(tx("Any pipeline", "أي مسار"));
    case "conversation_opened":
      return withConds(names(config.sources, SOURCE_LABEL) || tx("Any source", "أي مصدر"));
    case "conversation_closed": {
      const cats = names(config.categoryNames);
      return withConds(cats ? tx(`Category: ${cats}`, `التصنيف: ${cats}`) : names(config.sources, SOURCE_LABEL) || tx("Any closing", "أي إغلاق"));
    }
    case "contact_tag_updated": {
      const tags = names(config.tags) || tx("any tag", "أي وسم");
      const action = config.action === "removed" ? tx("Removed", "إزالة") : config.action === "added" ? tx("Added", "إضافة") : tx("Added or removed", "إضافة أو إزالة");
      return withConds(`${action}: ${tags}`);
    }
    case "contact_field_updated":
      return withConds(listOf(config.fields).map((f) => fieldLabel(f, tx)).join(tx(", ", "، ")) || tx("Any field", "أي حقل"));
    case "lifecycle_updated": {
      const stages = listOf(config.stages).map((k) => ctx.lifecycleLabel?.(k) ?? k).join(tx(", ", "، "));
      return withConds(stages ? tx(`Into ${stages}`, `إلى ${stages}`) : tx("Any stage", "أي مرحلة"));
    }
    case "click_to_chat_ad": {
      const n = listOf(config.adIds).length;
      return withConds(n ? tx(`${n} selected ads`, `${n} إعلانات محددة`) : tx("Any ad", "أي إعلان"));
    }
    case "order_created": {
      const min = config.minValue;
      return withConds(min !== undefined && min !== null && min !== "" ? tx(`Value ≥ ${min}`, `القيمة ≥ ${min}`) : tx("Any order", "أي طلب"));
    }
    case "manual":
      return tx("Started by a workflow, the API or AI", "تبدأ من أتمتة أو API أو الذكاء الاصطناعي");
    case "shortcut":
      return tx("Run from the Inbox", "تُشغَّل من صندوق الوارد");
  }
}

const blank = (s: string | undefined | null) => !s || !s.trim();
const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,29}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;
const FIELD_KEY = /^(custom:)?[A-Za-z0-9_]{1,64}$/;

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Why one branch/exit condition is incomplete, or null. */
export function validateCondition(c: BranchCondition, tx: Tx): string | null {
  if ((c.category === "contact_field" || c.category === "variable") && blank(c.field)) return tx("Pick a field for every condition", "اختر حقلاً لكل شرط");
  const op = c.operator;
  if (op === "has_any" || op === "has_all" || op === "has_none") {
    return Array.isArray(c.value) && c.value.length > 0 ? null : tx("Add at least one value to every list condition", "أضف قيمة واحدة على الأقل لكل شرط قائمة");
  }
  if (op === "between") return c.value === undefined || c.value === null || c.value === "" || c.value2 === undefined || c.value2 === null || c.value2 === "" ? tx("Fill in both ends of “between”", "املأ طرفي «بين»") : null;
  if (op === "exists" || op === "not_exists" || c.category === "conversation_status") return null;
  return c.value === undefined || c.value === null || (typeof c.value === "string" && !c.value.trim()) ? tx("Enter a value for every condition", "أدخل قيمة لكل شرط") : null;
}

export function validateGroup(g: ConditionGroup | null | undefined, tx: Tx): string | null {
  if (!g) return null;
  if (g.conditions.length > MAX_CONDITIONS) return tx(`At most ${MAX_CONDITIONS} conditions`, `${MAX_CONDITIONS} شروط كحد أقصى`);
  for (const c of g.conditions) {
    const e = validateCondition(c, tx);
    if (e) return e;
  }
  return null;
}

/** Why a step can't run yet, or null when it's complete. `graph` enables jump target checks. */
export function validateStep(step: WorkflowStep, tx: Tx, graph?: WorkflowStepGraph): string | null {
  switch (step.type) {
    case "condition":
      if (blank(step.config.field)) return tx("Pick a field to check", "اختر حقلاً للفحص");
      if (blank(step.config.value)) return tx("Enter a value to compare", "أدخل قيمة للمقارنة");
      return null;
    case "ai_condition":
      return blank(step.config.prompt) ? tx("Write the yes/no question", "اكتب سؤال نعم/لا") : null;
    case "send_whatsapp":
      return blank(step.config.message) ? tx("Message is empty", "الرسالة فارغة") : null;
    case "send_whatsapp_template":
      if (blank(step.config.name)) return tx("Pick an approved template", "اختر قالبًا معتمدًا");
      return step.config.variables.some((v) => blank(v)) ? tx("Fill in every template variable", "املأ جميع متغيرات القالب") : null;
    case "ask_agent":
      return blank(step.config.prompt) ? tx("Prompt is empty", "الطلب فارغ") : null;
    case "notify_staff":
      return null;
    case "delay": {
      const { amount, unit } = step.config;
      if (!(Number.isFinite(amount) && amount > 0)) return tx("Wait time must be more than 0", "يجب أن تكون مدة الانتظار أكبر من 0");
      if (amount * (DELAY_MS[unit] ?? 0) > MAX_WAIT_MS) return tx("A wait can be at most 7 days", "لا يمكن أن يتجاوز الانتظار 7 أيام");
      return null;
    }
    case "update_data": {
      const c = step.config;
      if ((c.operation === "add_tag" || c.operation === "remove_tag") && blank(c.tag)) return tx("Enter a tag", "أدخل وسماً");
      if (c.operation === "move_ticket_stage" && blank(c.stageId)) return tx("Pick a stage", "اختر مرحلة");
      if (c.operation === "update_contact_field") {
        const list = fieldAssignments(c);
        if (list.length === 0) return tx("Add a field to update", "أضف حقلاً للتحديث");
        if (list.some((f) => blank(f.field))) return tx("Pick a field for every row", "اختر حقلاً لكل صف");
        if (list.some((f) => !FIELD_KEY.test(f.field))) return tx("A field key is not valid", "مفتاح أحد الحقول غير صالح");
        // Legacy single-field rows must keep a value (custom fields may be cleared).
        if (!Array.isArray(c.fields) && blank(c.value)) return tx("Enter the new value", "أدخل القيمة الجديدة");
      }
      return null;
    }
    case "branch": {
      const branches = step.config.branches ?? [];
      if (branches.length === 0) return tx("Add at least one branch", "أضف مسارًا واحدًا على الأقل");
      if (branches.length > MAX_BRANCHES) return tx(`At most ${MAX_BRANCHES} branches`, `${MAX_BRANCHES} مسارات كحد أقصى`);
      for (const b of branches) {
        if (b.conditions.length === 0) return tx(`Branch “${b.label || b.id}” needs a condition`, `المسار «${b.label || b.id}» يحتاج إلى شرط`);
        const e = validateGroup(b, tx);
        if (e) return e;
      }
      return null;
    }
    case "assign":
      if (step.config.target === "user" && blank(step.config.userId)) return tx("Pick a team member", "اختر موظفًا");
      if (step.config.target === "team" && blank(step.config.teamId)) return tx("Pick a team", "اختر فريقًا");
      return null;
    case "open_conversation":
    case "close_conversation":
      return null;
    case "add_comment":
      if (blank(step.config.text)) return tx("Note is empty", "الملاحظة فارغة");
      return step.config.text.length > 5000 ? tx("Note is too long (max 5000)", "الملاحظة طويلة جدًا (5000 حرف كحد أقصى)") : null;
    case "jump_to": {
      if (blank(step.config.stepId)) return tx("Pick the step to jump to", "اختر الخطوة المراد الانتقال إليها");
      if (graph && !graph.steps[step.config.stepId]) return tx("The jump target was deleted", "خطوة الانتقال حُذفت");
      const m = step.config.maxJumps;
      return Number.isInteger(m) && m >= 1 && m <= MAX_JUMPS ? null : tx(`Repeat 1 to ${MAX_JUMPS} times`, `كرّر من 1 إلى ${MAX_JUMPS} مرات`);
    }
    case "trigger_workflow":
      return blank(step.config.workflowId) ? tx("Pick a workflow to start", "اختر أتمتة لتشغيلها") : null;
    case "date_time": {
      const c = step.config;
      if (blank(c.timezone) || !isValidTimezone(c.timezone)) return tx("Pick a valid time zone", "اختر منطقة زمنية صحيحة");
      if (c.mode === "date_range") {
        if (!LOCAL_DATETIME.test(c.from ?? "") || !LOCAL_DATETIME.test(c.to ?? "")) return tx("Set the start and end date and time", "حدّد تاريخ ووقت البداية والنهاية");
        return c.from < c.to ? null : tx("The start must be before the end", "يجب أن تكون البداية قبل النهاية");
      }
      let any = false;
      for (const d of WEEKDAYS) {
        for (const r of c.hours?.[d] ?? []) {
          if (!HHMM.test(r.from) || !HHMM.test(r.to)) return tx("Every time range needs a start and end", "كل فترة تحتاج إلى بداية ونهاية");
          if (r.from === r.to) return tx("A range can't start and end at the same time", "لا يمكن أن تبدأ الفترة وتنتهي في الوقت نفسه");
          any = true;
        }
      }
      return any ? null : tx("Add business hours on at least one day", "أضف ساعات عمل ليوم واحد على الأقل");
    }
    case "http_request": {
      const c = step.config;
      if (!(HTTP_METHODS as readonly string[]).includes(c.method)) return tx("Pick a method", "اختر طريقة الطلب");
      if (blank(c.url)) return tx("Enter the URL", "أدخل الرابط");
      if (!/^https?:\/\//i.test(c.url) && !c.url.startsWith("{{")) return tx("The URL must start with http:// or https://", "يجب أن يبدأ الرابط بـ http:// أو https://");
      if ((c.headers ?? []).length > MAX_HTTP_HEADERS) return tx(`At most ${MAX_HTTP_HEADERS} headers`, `${MAX_HTTP_HEADERS} ترويسات كحد أقصى`);
      if ((c.headers ?? []).some((h) => blank(h.key))) return tx("Every header needs a name", "كل ترويسة تحتاج إلى اسم");
      if (c.saveStatusAs && !VAR_NAME.test(c.saveStatusAs)) return tx("The status variable name is not valid", "اسم متغير الحالة غير صالح");
      if ((c.mappings ?? []).length > MAX_MAPPINGS) return tx(`At most ${MAX_MAPPINGS} mappings`, `${MAX_MAPPINGS} ربطات كحد أقصى`);
      for (const m of c.mappings ?? []) {
        if (blank(m.path) || !m.path.startsWith("$")) return tx("Every mapping needs a path starting with $", "كل ربط يحتاج إلى مسار يبدأ بـ $");
        if (!VAR_NAME.test(m.var ?? "")) return tx("Every mapping needs a variable name", "كل ربط يحتاج إلى اسم متغير");
      }
      return null;
    }
    case "update_lifecycle":
      return step.config.key !== null && blank(step.config.key) ? tx("Pick a stage", "اختر مرحلة") : null;
    case "send_capi_event":
      return step.config.eventName === "Purchase" && blank(step.config.value) ? tx("Enter the purchase value", "أدخل قيمة الشراء") : null;
    case "create_order":
      return blank(step.config.value) ? tx("Enter the order value", "أدخل قيمة الطلب") : null;
    case "ask_question": {
      const c = step.config;
      if (blank(c.text)) return tx("Write the question", "اكتب السؤال");
      if (c.text.length > 2000) return tx("The question is too long (max 2000)", "السؤال طويل جدًا (2000 حرف كحد أقصى)");
      if (c.type === "choice") {
        const opts = c.options ?? [];
        if (opts.length < 2 || opts.some((o) => blank(o))) return tx("Add at least two options", "أضف خيارين على الأقل");
        if (opts.length > MAX_CHOICE_OPTIONS) return tx(`At most ${MAX_CHOICE_OPTIONS} options`, `${MAX_CHOICE_OPTIONS} خيارات كحد أقصى`);
        if (opts.some((o) => o.length > MAX_CHOICE_LENGTH)) return tx(`Options are at most ${MAX_CHOICE_LENGTH} characters`, `الخيار ${MAX_CHOICE_LENGTH} حرفًا كحد أقصى`);
      }
      if (c.saveTo) {
        if (blank(c.saveTo.key)) return tx("Pick where to save the answer", "اختر مكان حفظ الإجابة");
        if (c.saveTo.kind === "var" && !VAR_NAME.test(c.saveTo.key)) return tx("The variable name is not valid", "اسم المتغير غير صالح");
      }
      const t = c.timeoutMinutes;
      return Number.isFinite(t) && t >= 1 && t <= MAX_QUESTION_TIMEOUT_MINUTES ? null : tx("Wait for a reply between 1 minute and 7 days", "مدة انتظار الرد بين دقيقة و7 أيام");
    }
  }
}

export function validateTrigger(type: WorkflowTriggerType, config: Record<string, unknown>, tx: Tx): string | null {
  if (type === "schedule" && blank(config.cron as string | undefined)) return tx("Set when it runs", "حدّد وقت التشغيل");
  const conds = (config.conditions as PayloadCondition[] | undefined) ?? [];
  if (conds.length > MAX_CONDITIONS) return tx(`At most ${MAX_CONDITIONS} conditions`, `${MAX_CONDITIONS} شروط كحد أقصى`);
  if (conds.some((c) => blank(c.path))) return tx("Every condition needs a field path", "كل شرط يحتاج إلى مسار حقل");
  if (type === "webhook") {
    const id = config.identifier as { type?: string; path?: string } | null | undefined;
    if (id && blank(id.path)) return tx("Enter the JSON path of the contact identifier", "أدخل مسار JSON لمعرّف جهة الاتصال");
    const vars = (config.variables as Array<{ path?: string; var?: string }> | undefined) ?? [];
    if (vars.length > 10) return tx("At most 10 variables", "10 متغيرات كحد أقصى");
    if (vars.some((v) => blank(v.path) || !VAR_NAME.test(v.var ?? ""))) return tx("Every variable needs a path and a name", "كل متغير يحتاج إلى مسار واسم");
  }
  if (type === "order_created" && config.minValue !== undefined && config.minValue !== null && config.minValue !== "" && !Number.isFinite(Number(config.minValue))) {
    return tx("Minimum value must be a number", "يجب أن تكون القيمة الدنيا رقمًا");
  }
  return null;
}

/**
 * Issues that block publishing: the trigger plus every reachable step.
 * Unreachable steps don't count because the builder prunes them on save.
 */
export function countIssues(graph: WorkflowStepGraph, triggerType: WorkflowTriggerType, triggerConfig: Record<string, unknown>, tx: Tx): number {
  const order = orderedStepIds(graph);
  const stepIssues = order.filter((id) => validateStep(graph.steps[id], tx, graph) !== null).length;
  return stepIssues + (validateTrigger(triggerType, triggerConfig, tx) ? 1 : 0) + (order.length > MAX_STEPS ? 1 : 0);
}

export { MAX_STEPS };
