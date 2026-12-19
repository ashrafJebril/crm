import { Global, Module } from "@nestjs/common";
import { WebhookRawController } from "./webhook-raw.controller";
import { WebhookRawService } from "./webhook-raw.service";

/**
 * respond.io parity (parity:meta): raw Meta webhook store + replay.
 * Global so the Meta webhook services (IntegrationsModule) inject it with
 * `@Optional()` and register their processors without an import cycle.
 */
@Global()
@Module({
  controllers: [WebhookRawController],
  providers: [WebhookRawService],
  exports: [WebhookRawService],
})
export class WebhookRawModule {}
