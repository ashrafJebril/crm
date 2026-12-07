import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate, type ValidationError } from "class-validator";
import { CreateTemplateDto, UpdateTemplateDto } from "./templates.module";

/** Same options as the global ValidationPipe in main.ts; nested errors included. */
async function errors(cls: new () => object, plain: Record<string, unknown>): Promise<string[]> {
  const inst = plainToInstance(cls, plain);
  const errs = await validate(inst, { whitelist: true, forbidNonWhitelisted: true });
  const flat = (e: ValidationError): string[] => [
    ...Object.values(e.constraints ?? {}),
    ...(e.children ?? []).flatMap(flat),
  ];
  return errs.flatMap(flat);
}

describe("template DTOs: an AUTHENTICATION template's options", () => {
  const base = { name: "kewy_otp", lang: "ar", category: "AUTHENTICATION" };

  it("takes the security line and an expiry of 1 to 90 minutes, or no expiry", async () => {
    expect(await errors(CreateTemplateDto, { ...base, authentication: { addSecurityRecommendation: true, codeExpirationMinutes: 5 } })).toEqual([]);
    expect(await errors(CreateTemplateDto, { ...base, authentication: { codeExpirationMinutes: 1 } })).toEqual([]);
    expect(await errors(CreateTemplateDto, { ...base, authentication: { codeExpirationMinutes: 90 } })).toEqual([]);
    expect(await errors(CreateTemplateDto, { ...base, authentication: { codeExpirationMinutes: null } })).toEqual([]);
    expect(await errors(CreateTemplateDto, { ...base, authentication: {} })).toEqual([]);
    expect(await errors(CreateTemplateDto, base)).toEqual([]);
    expect(await errors(UpdateTemplateDto, { authentication: { addSecurityRecommendation: false, codeExpirationMinutes: 10 } })).toEqual([]);
  });

  it("refuses an expiry outside Meta's range, a fraction, a string, and unknown option fields", async () => {
    expect(await errors(CreateTemplateDto, { ...base, authentication: { codeExpirationMinutes: 0 } })).toHaveLength(1);
    expect(await errors(CreateTemplateDto, { ...base, authentication: { codeExpirationMinutes: 91 } })).toHaveLength(1);
    expect(await errors(CreateTemplateDto, { ...base, authentication: { codeExpirationMinutes: 2.5 } })).toHaveLength(1);
    expect(await errors(UpdateTemplateDto, { authentication: { codeExpirationMinutes: "5" } })).not.toEqual([]);
    expect(await errors(UpdateTemplateDto, { authentication: { addSecurityRecommendation: "yes" } })).toHaveLength(1);
    expect(await errors(CreateTemplateDto, { ...base, authentication: { otpType: "one_tap" } })).toHaveLength(1);
  });
});
