import { describe, expect, it } from "vitest";
import { AUTH_EXPIRY_DEFAULT, authOptionsFrom, parseAuthExpiry } from "./authTemplate";

describe("authOptionsFrom", () => {
  it("gives a new template, or one Meta has not listed yet, the defaults", () => {
    const defaults = { addSecurityRecommendation: true, codeExpirationMinutes: AUTH_EXPIRY_DEFAULT };
    expect(authOptionsFrom(undefined)).toEqual(defaults);
    expect(authOptionsFrom(null)).toEqual(defaults);
    expect(authOptionsFrom({ body: null, footer: null })).toEqual(defaults);
    expect(authOptionsFrom({ body: "  ", footer: "" })).toEqual(defaults);
  });

  it("reads both options back from Meta's English text", () => {
    expect(
      authOptionsFrom({
        body: "*{{1}}* is your verification code. For your security, do not share this code.",
        footer: "This code expires in 5 minutes.",
      }),
    ).toEqual({ addSecurityRecommendation: true, codeExpirationMinutes: 5 });
    expect(authOptionsFrom({ body: "*{{1}}* is your verification code.", footer: null })).toEqual({
      addSecurityRecommendation: false,
      codeExpirationMinutes: null,
    });
  });

  it("reads Arabic text, with Western or Arabic-Indic digits", () => {
    expect(
      authOptionsFrom({
        body: "*{{1}}* هو رمز التحقق الخاص بك. للحفاظ على أمانك، لا تشارك هذا الرمز.",
        footer: "تنتهي صلاحية هذا الرمز خلال 10 دقائق.",
      }),
    ).toEqual({ addSecurityRecommendation: true, codeExpirationMinutes: 10 });
    expect(authOptionsFrom({ body: "*{{1}}* هو رمز التحقق الخاص بك.", footer: "تنتهي صلاحية هذا الرمز خلال ٥ دقائق." })).toEqual({
      addSecurityRecommendation: false,
      codeExpirationMinutes: 5,
    });
  });

  it("drops an expiry outside Meta's range rather than guessing", () => {
    expect(authOptionsFrom({ body: "x.", footer: "Expires in 120 minutes." }).codeExpirationMinutes).toBeNull();
    expect(authOptionsFrom({ body: "x.", footer: "No number here." }).codeExpirationMinutes).toBeNull();
  });
});

describe("parseAuthExpiry", () => {
  it("takes empty as no expiry line, and a whole 1 to 90", () => {
    expect(parseAuthExpiry("")).toEqual({ ok: true, minutes: null });
    expect(parseAuthExpiry("   ")).toEqual({ ok: true, minutes: null });
    expect(parseAuthExpiry("1")).toEqual({ ok: true, minutes: 1 });
    expect(parseAuthExpiry(" 90 ")).toEqual({ ok: true, minutes: 90 });
    expect(parseAuthExpiry("٥")).toEqual({ ok: true, minutes: 5 });
  });

  it("refuses 0, more than 90, fractions, signs and words", () => {
    for (const raw of ["0", "91", "2.5", "-5", "+5", "5m", "five"]) {
      expect(parseAuthExpiry(raw)).toEqual({ ok: false });
    }
  });
});
