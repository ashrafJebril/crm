import { Body, Controller, Headers, HttpCode, Post } from "@nestjs/common";
import { Public } from "../auth/public.decorator";
import { LoyaltyOtpSendDto } from "./loyalty-otp.dto";
import { LoyaltyOtpService } from "./loyalty-otp.service";

/**
 * Loyalty OTP: the Kewy loyalty platform's sign-up codes, sent from this
 * CRM's WhatsApp number. Trust via `x-loyalty-secret` (LOYALTY_OTP_SECRET).
 * Answers `{ ok, messageId, replayed }`, or an error whose `message` is a
 * stable `loyalty_otp.*` key (LoyaltyOtpService).
 */
@Controller("webhooks/loyalty")
export class LoyaltyOtpController {
  constructor(private readonly svc: LoyaltyOtpService) {}

  @Public()
  @Post("otp")
  @HttpCode(200)
  send(@Headers("x-loyalty-secret") secret: string | undefined, @Body() body: LoyaltyOtpSendDto) {
    this.svc.verifySecret(secret);
    return this.svc.send(body);
  }
}
