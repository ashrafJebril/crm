import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { makeTx } from "@/lib/tx";
import { AuthTemplateFields } from "./TemplateEditor";

// A .ts file (vitest runs src/**/*.test.ts only), so createElement instead of JSX.
const noop = () => {};
const render = (lang: "en" | "ar", security: boolean, expiry: string) =>
  renderToStaticMarkup(
    createElement(AuthTemplateFields, { tx: makeTx(lang), security, onSecurity: noop, expiry, onExpiry: noop }),
  );

describe("AuthTemplateFields (AUTHENTICATION templates)", () => {
  it("says WhatsApp writes the text, and offers only the security line and the expiry", () => {
    const html = render("en", true, "5");
    expect(html).toContain("WhatsApp writes this message itself");
    expect(html).toContain("Copy code");
    expect(html).toContain("For your security, do not share this code.");
    expect(html).toContain("minutes, 1 to 90");
    expect(html).toMatch(/type="checkbox"[^>]*checked=""/);
    expect(html).toContain('value="5"');
    // No body, footer or button editor of its own.
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("Add button");
  });

  it("shows the options as saved: no security line, no expiry", () => {
    const html = render("en", false, "");
    expect(html).not.toMatch(/type="checkbox"[^>]*checked/);
    expect(html).toContain('value=""');
  });

  it("speaks Arabic in an Arabic workspace", () => {
    const html = render("ar", true, "10");
    expect(html).toContain("يكتب واتساب نص هذه الرسالة بنفسه");
    expect(html).toContain("حفاظًا على أمانك، لا تشارك هذا الرمز.");
  });
});
