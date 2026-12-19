/**
 * `ask_question`: the question text sent to the contact and the validation
 * of their reply. The runner sends the question, parks the run until the next
 * inbound message of the conversation (or the timeout) and resumes it.
 */
import { AskQuestionConfig } from "../workflow-steps";

const ARABIC_DIGITS = /[٠-٩۰-۹]/g;
const asciiDigits = (s: string) =>
  s.replace(ARABIC_DIGITS, (d) => {
    const c = d.charCodeAt(0);
    return String(c >= 0x06f0 ? c - 0x06f0 : c - 0x0660);
  });

/** The message the contact receives (choices listed as a numbered menu). */
export function questionText(config: AskQuestionConfig, resolvedText: string): string {
  if (config.type !== "choice" || !config.options?.length) return resolvedText;
  const lines = config.options.map((o, i) => `${i + 1}. ${o}`);
  return `${resolvedText}\n\n${lines.join("\n")}`;
}

export type AnswerCheck = { valid: true; value: string | number } | { valid: false; reason: string };

/** Validate a reply for the question's type and normalize it. */
export function validateAnswer(config: AskQuestionConfig, raw: string | null | undefined): AnswerCheck {
  const text = (raw ?? "").trim();
  if (!text) return { valid: false, reason: "empty" };
  switch (config.type) {
    case "text":
      return { valid: true, value: text.slice(0, 2000) };
    case "number": {
      const n = Number(asciiDigits(text).replace(/,/g, ""));
      if (!Number.isFinite(n)) return { valid: false, reason: "not_a_number" };
      if (typeof config.min === "number" && n < config.min) return { valid: false, reason: "below_min" };
      if (typeof config.max === "number" && n > config.max) return { valid: false, reason: "above_max" };
      return { valid: true, value: n };
    }
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text) ? { valid: true, value: text.toLowerCase() } : { valid: false, reason: "not_an_email" };
    case "phone": {
      const digits = asciiDigits(text).replace(/[\s()-]/g, "");
      return /^\+?\d{7,15}$/.test(digits) ? { valid: true, value: digits } : { valid: false, reason: "not_a_phone" };
    }
    case "url": {
      const candidate = /^https?:\/\//i.test(text) ? text : `https://${text}`;
      try {
        const u = new URL(candidate);
        if (!u.hostname.includes(".")) return { valid: false, reason: "not_a_url" };
        return { valid: true, value: u.toString() };
      } catch {
        return { valid: false, reason: "not_a_url" };
      }
    }
    case "choice": {
      const options = config.options ?? [];
      const num = Number(asciiDigits(text));
      if (Number.isInteger(num) && num >= 1 && num <= options.length) return { valid: true, value: options[num - 1] };
      const hit = options.find((o) => o.trim().toLowerCase() === text.toLowerCase());
      return hit ? { valid: true, value: hit } : { valid: false, reason: "not_an_option" };
    }
  }
}
