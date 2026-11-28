import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * An effect written `useEffect(() => el.scrollIntoView(...))` returns what the
 * call returns, and React runs that as the effect's cleanup. Chrome's scroll
 * methods now return a Promise, so React then calls a Promise and the screen
 * crashes ("n is not a function" — Try your agent, 2026-11-29). Scroll calls in
 * an effect need a block body.
 */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

describe("effects never return a scroll call", () => {
  it("has no expression-bodied effect that scrolls", () => {
    const bad = /use(Layout)?Effect\(\s*\(\)\s*=>\s*[^{\s][^\n]*\.scroll(IntoView|To|By)?\??\.?\(/;
    const offenders = files(join(__dirname, "..")).filter((f) => bad.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
