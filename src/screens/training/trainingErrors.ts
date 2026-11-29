import { ApiError } from "@/api/client";
import { NO_PERMISSION_AR, NO_PERMISSION_EN } from "@/auth/usePermissions";
import type { Tx } from "@/lib/tx";
import type { Message } from "@/lib/types";
import { errorKey } from "../knowledge/knowledgeErrors";

/** An AI reply staff can flag: delivered (not a shadow draft) and known to l. */
export function canFlag(m: Message): boolean {
  return m.from === "ai" && !!m.lMessageId && !m.agent?.includes("shadow");
}

const COPY: Record<string, [en: string, ar: string]> = {
  "training.message_not_found": ["That message couldn't be found.", "تعذّر العثور على هذه الرسالة."],
  "training.not_flaggable": ["This message can't be flagged.", "لا يمكن الإبلاغ عن هذه الرسالة."],
  "training.already_flagged": ["This reply is already flagged.", "تم الإبلاغ عن هذا الرد مسبقًا."],
  "training.flag_not_found": ["That flag no longer exists.", "لم يعد هذا البلاغ موجودًا."],
  "training.flag_not_open": ["This flag has already been handled.", "تمت معالجة هذا البلاغ بالفعل."],
  "training.draft_failed": ["The AI couldn't draft a rule. Try again.", "تعذّر على الذكاء الاصطناعي صياغة قاعدة. حاول مجددًا."],
  "training.correction_not_found": ["That correction no longer exists.", "لم يعد هذا التصحيح موجودًا."],
  "training.agent_not_found": ["The AI agent isn't set up yet.", "لم يتم إعداد الوكيل الذكي بعد."],
  "training.agent_off": ["Your AI agent isn't connected yet", "وكيل الذكاء الاصطناعي غير متصل بعد"],
  "training.workspace_not_found": ["Your AI agent isn't connected yet", "وكيل الذكاء الاصطناعي غير متصل بعد"],
};

/** Localized text for anything a training call can throw (keys: backend/src/training); generic fallback otherwise. */
export function trainingErrorText(err: unknown, tx: Tx): string {
  if (err instanceof ApiError && err.status === 403) return tx(NO_PERMISSION_EN, NO_PERMISSION_AR);
  const hit = COPY[errorKey(err)];
  if (hit) return tx(hit[0], hit[1]);
  return tx("Something went wrong. Try again.", "حدث خطأ ما. حاول مجددًا.");
}

/** True when the error is the backend's `training.already_flagged`. */
export const isAlreadyFlagged = (err: unknown): boolean => errorKey(err) === "training.already_flagged";
