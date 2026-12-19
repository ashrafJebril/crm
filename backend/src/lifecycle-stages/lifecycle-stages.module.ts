import { Global, Module } from "@nestjs/common";
import { LIFECYCLE_SERVICE } from "../parity/parity-contracts";
import { ContactLifecycleController, LifecycleStagesController } from "./lifecycle-stages.controller";
import { LifecycleStagesService } from "./lifecycle-stages.service";

/**
 * respond.io parity — Configurable lifecycle stages, contact lifecycle changes + history, contact blocking. Owner: parity:lifecycle-contacts.
 * Global so the workflow engine and other modules inject its services without import cycles.
 */
@Global()
@Module({
  imports: [],
  controllers: [LifecycleStagesController, ContactLifecycleController],
  providers: [LifecycleStagesService, { provide: LIFECYCLE_SERVICE, useExisting: LifecycleStagesService }],
  exports: [LifecycleStagesService, LIFECYCLE_SERVICE],
})
export class LifecycleStagesModule {}
