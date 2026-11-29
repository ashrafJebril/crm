import { describe, expect, it } from "vitest";
import { buildEditBody, headerRowsFromNames } from "./toolJson";

const base = { name: "n", description: "d", method: "GET", url_template: "https://x/{a}" };
const json = { body_template: "", param_descriptions: "" };

describe("buildEditBody", () => {
  it("sends a blank value on a saved header as null (keep)", () => {
    const r = buildEditBody(base, json, [{ name: "x-api-key", value: "", saved: true }]);
    expect(r).toEqual({ ok: true, body: expect.objectContaining({ headers: { "x-api-key": null } }) });
  });

  it("sends a typed value as a string, new rows included", () => {
    const r = buildEditBody(base, json, [
      { name: "x-api-key", value: "new", saved: true },
      { name: "x-extra", value: "v", saved: false },
    ]);
    expect(r).toEqual({
      ok: true,
      body: expect.objectContaining({ headers: { "x-api-key": "new", "x-extra": "v" } }),
    });
  });

  it("leaves a removed row out and skips rows without a name", () => {
    const r = buildEditBody(base, json, [{ name: "  ", value: "v", saved: false }]);
    expect(r).toEqual({ ok: true, body: expect.objectContaining({ headers: {} }) });
  });

  it("clears an empty body template with null and empty param descriptions with {}", () => {
    expect(buildEditBody(base, json, [])).toEqual({
      ok: true,
      body: { ...base, headers: {}, body_template: null, param_descriptions: {} },
    });
  });

  it("parses the JSON boxes and reports a bad one", () => {
    const ok = buildEditBody(base, { body_template: '{"a": "{a}"}', param_descriptions: '{"a": "A"}' }, []);
    expect(ok).toEqual({
      ok: true,
      body: expect.objectContaining({ body_template: { a: "{a}" }, param_descriptions: { a: "A" } }),
    });
    expect(buildEditBody(base, { body_template: "[1]", param_descriptions: "" }, [])).toEqual({
      ok: false,
      field: "body_template",
    });
    expect(buildEditBody(base, { body_template: "", param_descriptions: '{"a": 1}' }, [])).toEqual({
      ok: false,
      field: "param_descriptions",
    });
  });
});

describe("headerRowsFromNames", () => {
  it("makes a saved, empty-valued row per header name", () => {
    expect(headerRowsFromNames(["a", "b"])).toEqual([
      { name: "a", value: "", saved: true },
      { name: "b", value: "", saved: true },
    ]);
  });
});
