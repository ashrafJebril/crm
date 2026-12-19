import { Global, Module } from "@nestjs/common";
import { CAPI_SERVICE, ORDERS_SERVICE } from "../parity/parity-contracts";
import { CapiController } from "./capi.controller";
import { CapiOutboxScheduler } from "./capi-outbox.scheduler";
import { CapiService } from "./capi.service";
import { ContactOrdersController, OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";

/**
 * respond.io parity — Orders (revenue source of truth), attribution, Meta Conversions API outbox. Owner: parity:orders-capi.
 * Global so the workflow engine and other modules inject its services without import cycles.
 */
@Global()
@Module({
  imports: [],
  controllers: [OrdersController, ContactOrdersController, CapiController],
  providers: [
    CapiService,
    OrdersService,
    CapiOutboxScheduler,
    { provide: CAPI_SERVICE, useExisting: CapiService },
    { provide: ORDERS_SERVICE, useExisting: OrdersService },
  ],
  exports: [CapiService, OrdersService, CAPI_SERVICE, ORDERS_SERVICE],
})
export class OrdersModule {}
