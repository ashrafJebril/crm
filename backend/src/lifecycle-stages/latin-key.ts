/**
 * Latin machine keys (lifecycle stage keys, custom field keys) derived from
 * human labels that are often Arabic. Keys are what workflows, the API and
 * imports reference, so they must stay ASCII: `[a-z][a-z0-9_]*`.
 */

const AR_TO_LATIN: Record<string, string> = {
  "ا": "a", "أ": "a", "إ": "i", "آ": "a", "ٱ": "a",
  "ب": "b", "ت": "t", "ث": "th", "ج": "j", "ح": "h", "خ": "kh",
  "د": "d", "ذ": "dh", "ر": "r", "ز": "z", "س": "s", "ش": "sh",
  "ص": "s", "ض": "d", "ط": "t", "ظ": "z", "ع": "a", "غ": "gh",
  "ف": "f", "ق": "q", "ك": "k", "ل": "l", "م": "m", "ن": "n",
  "ه": "h", "ة": "a", "و": "w", "ي": "y", "ى": "a", "ء": "",
  "ئ": "e", "ؤ": "o", "پ": "p", "چ": "ch", "گ": "g", "ڤ": "v", "ک": "k", "ی": "y",
};

/** Arabic → Latin letters; diacritics and tatweel dropped; Arabic digits → ASCII. */
export function transliterate(s: string): string {
  return (s ?? "")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0600-\u06FF]/g, (ch) => AR_TO_LATIN[ch] ?? "");
}

export const KEY_MAX = 40;
export const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

/** True for a valid explicit key (`lead`, `hot_lead`, `field_2`). */
export function isValidKey(key: unknown): key is string {
  return typeof key === "string" && KEY_RE.test(key);
}

/**
 * A latin slug for a label, or "" when nothing usable is left (the caller
 * then falls back to e.g. `stage_N` / `field_N`). A leading digit gets a
 * prefix so the result always matches KEY_RE.
 */
export function latinKey(label: string, digitPrefix = "k", max = KEY_MAX): string {
  let s = transliterate(label)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!s) return "";
  if (/^[0-9]/.test(s)) s = `${digitPrefix}_${s}`;
  return s.slice(0, max).replace(/_+$/, "");
}

/** `base`, or `base_2`, `base_3`… — the first one not in `taken`. */
export function uniqueKey(base: string, taken: Set<string>, max = KEY_MAX): string {
  let key = base;
  for (let i = 2; taken.has(key); i++) {
    const suffix = `_${i}`;
    key = `${base.slice(0, max - suffix.length)}${suffix}`;
  }
  return key;
}
