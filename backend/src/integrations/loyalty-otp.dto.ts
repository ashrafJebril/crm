import { IsIn, Matches } from "class-validator";

/** POST /webhooks/loyalty/otp: one code to one phone, from the loyalty platform. */
export class LoyaltyOtpSendDto {
  /** E.164, with the "+". */
  @Matches(/^\+[1-9]\d{7,14}$/, { message: "phone must be E.164" })
  phone!: string;

  /** The code itself; loyalty makes and checks it. Never stored here. */
  @Matches(/^\d{4,8}$/, { message: "code must be 4 to 8 digits" })
  code!: string;

  /** The customer's language: picks the template's language. */
  @IsIn(["ar", "en"])
  locale!: "ar" | "en";

  /** One id per code (loyalty's challenge id): a retry with it never sends twice. */
  @Matches(/^[A-Za-z0-9_-]{8,100}$/, { message: "requestId must be 8 to 100 of A-Z a-z 0-9 _ -" })
  requestId!: string;
}
