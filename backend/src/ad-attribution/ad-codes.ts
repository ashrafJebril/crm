import { adsError } from "./ad-errors";

/**
 * Message codes (pure): a short token an ad's pre-filled message carries,
 * such as `K1`, so a conversation can be tied to an ad on channels that send
 * no referral (Messenger, Instagram, a plain wa.me link).
 */

export const CODES_MAX = 20;
/**
 * 2 to 20 letters, digits or hyphens, starting with a letter or digit.
 * No `%` or `_`: the code is also an ILIKE pattern in the prefilter.
 */
const CODE = /^[A-Za-z0-9][A-Za-z0-9-]{1,19}$/;

/**
 * `codes=K1,K2 k3` → `["K1", "K2", "k3"]`: split on commas and whitespace,
 * first spelling kept, repeats (any letter case) dropped. A token that is not
 * a code, or more than CODES_MAX codes, is 400 `ads.codes_invalid`.
 */
export function parseCodes(raw: unknown): string[] {
  if (raw === undefined || raw === null || raw === "") return [];
  if (typeof raw !== "string") throw adsError("ads.codes_invalid");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of raw.split(/[\s,]+/)) {
    if (!token) continue;
    if (!CODE.test(token)) throw adsError("ads.codes_invalid");
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(token);
  }
  if (out.length > CODES_MAX) throw adsError("ads.codes_invalid");
  return out;
}

/**
 * The first code in a text, by position, or null. A code matches only as a
 * whole token (not inside a longer word or number, in any script), in any
 * letter case; the code is returned as the caller spelled it.
 */
export function codeMatcher(codes: string[]): (text: string | null | undefined) => string | null {
  if (codes.length === 0) return () => null;
  const spelled = new Map(codes.map((c) => [c.toLowerCase(), c]));
  // Codes are letters, digits and hyphens (`parseCodes`), none of which is
  // special outside a character class, so they go into the pattern as they are.
  const safe = codes.filter((c) => /^[A-Za-z0-9-]+$/.test(c));
  if (safe.length === 0) return () => null;
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${safe.join("|")})(?![\\p{L}\\p{N}])`, "iu");
  return (text) => {
    if (!text) return null;
    const m = re.exec(text);
    return m ? spelled.get(m[0].toLowerCase()) ?? null : null;
  };
}
