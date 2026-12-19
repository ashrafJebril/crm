/**
 * A small JSONPath subset for http_request response mappings:
 *   $            the whole document
 *   $.a.b        member access
 *   $.a[0].b     array index (negative counts from the end)
 *   $['a b']     quoted member ("…" or '…')
 * Anything else (filters, wildcards, recursive descent) is rejected.
 */
export type PathToken = string | number;

export function parseJsonPath(path: string): PathToken[] {
  const s = path.trim();
  if (!s.startsWith("$")) throw new Error(`JSONPath must start with $: ${path}`);
  const tokens: PathToken[] = [];
  let i = 1;
  while (i < s.length) {
    const ch = s[i];
    if (ch === ".") {
      const m = /^[A-Za-z0-9_$\u0600-\u06FF-]+/.exec(s.slice(i + 1));
      if (!m) throw new Error(`Invalid JSONPath near "${s.slice(i)}"`);
      tokens.push(m[0]);
      i += 1 + m[0].length;
    } else if (ch === "[") {
      const rest = s.slice(i);
      const idx = /^\[(-?\d+)\]/.exec(rest);
      const quoted = /^\[(['"])((?:\\.|(?!\1).)*)\1\]/.exec(rest);
      if (idx) {
        tokens.push(Number(idx[1]));
        i += idx[0].length;
      } else if (quoted) {
        tokens.push(quoted[2].replace(/\\(.)/g, "$1"));
        i += quoted[0].length;
      } else {
        throw new Error(`Invalid JSONPath near "${rest}"`);
      }
    } else {
      throw new Error(`Invalid JSONPath near "${s.slice(i)}"`);
    }
  }
  return tokens;
}

export function readJsonPath(doc: unknown, path: string): unknown {
  let cur: unknown = doc;
  for (const t of parseJsonPath(path)) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof t === "number") {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[t < 0 ? cur.length + t : t];
    } else {
      if (typeof cur !== "object" || Array.isArray(cur) || !Object.prototype.hasOwnProperty.call(cur, t)) return undefined;
      cur = (cur as Record<string, unknown>)[t];
    }
  }
  return cur;
}
