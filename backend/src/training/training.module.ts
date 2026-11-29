import { Module } from "@nestjs/common";
import { IntegrationsModule } from "../integrations/integrations.module";
import { TrainingController } from "./training.controller";
import { TrainingService } from "./training.service";

/** Owner-facing proxy to l's flag-and-train API (LJoteckClient comes from IntegrationsModule). */
@Module({
  imports: [IntegrationsModule],
  controllers: [TrainingController],
  providers: [TrainingService],
})
export class TrainingModule {}
