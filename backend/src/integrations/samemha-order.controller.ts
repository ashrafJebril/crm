import { Body, Controller, Headers, HttpCode, Post } from "@nestjs/common";
import { Public } from "../auth/public.decorator";
import { SamemhaOrderDto } from "./samemha-order.dto";
import { SamemhaOrderService } from "./samemha-order.service";

/**
 * Samemha order alerts: a new order in the Samemha shop becomes a WhatsApp
 * message to the shop's staff. Trust via `x-samemha-secret`
 * (SAMEMHA_ORDER_SECRET). See samemha-order.config.ts.
 */
@Controller("webhooks/samemha")
export class SamemhaOrderController {
  constructor(private readonly svc: SamemhaOrderService) {}

  @Public()
  @Post("order")
  @HttpCode(200)
  notify(@Headers("x-samemha-secret") secret: string | undefined, @Body() body: SamemhaOrderDto) {
    this.svc.verifySecret(secret);
    return this.svc.notify(body);
  }
}
