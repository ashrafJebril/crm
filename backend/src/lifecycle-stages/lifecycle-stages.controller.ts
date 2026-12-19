import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from "@nestjs/common";
import { Transform } from "class-transformer";
import { IsArray, IsBoolean, IsIn, IsOptional, IsString, MaxLength, ValidateIf } from "class-validator";
import { CurrentWorkspace } from "../common/current-workspace.decorator";
import type { EventActor } from "../conversation-events/conversation-events.service";
import { CurrentActor } from "./current-actor.decorator";
import { LifecycleStagesService, STAGE_KINDS, type StageKind } from "./lifecycle-stages.service";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class CreateLifecycleStageDto {
  @Transform(trim) @IsString() @MaxLength(60) name!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) key?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(16) emoji?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(500) description?: string | null;
  @IsOptional() @IsIn([...STAGE_KINDS]) kind?: StageKind;
}

export class UpdateLifecycleStageDto {
  @IsOptional() @Transform(trim) @IsString() @MaxLength(60) name?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(16) emoji?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(500) description?: string | null;
  @IsOptional() @IsIn([...STAGE_KINDS]) kind?: StageKind;
  @IsOptional() @IsBoolean() isDefault?: boolean;
  @IsOptional() @IsBoolean() isWon?: boolean;
  @IsOptional() @IsBoolean() archived?: boolean;
}

export class ReorderLifecycleStagesDto {
  @IsArray() @IsString({ each: true }) keys!: string[];
}

export class SetContactLifecycleDto {
  /** A stage key, or null to clear the contact's lifecycle. */
  @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(60) key!: string | null;
  @IsOptional() @IsString() conversationId?: string;
}

/** Stage settings (view: contacts.view; writes: settings.manage — see the permission map). */
@Controller("lifecycle-stages")
export class LifecycleStagesController {
  constructor(private readonly svc: LifecycleStagesService) {}

  @Get()
  list(@CurrentWorkspace() ws: string, @Query("includeArchived") includeArchived?: string) {
    return this.svc.list(ws, { includeArchived: includeArchived === "1" || includeArchived === "true" });
  }

  @Post()
  create(@CurrentWorkspace() ws: string, @Body() dto: CreateLifecycleStageDto) {
    return this.svc.create(ws, dto);
  }

  /** Declared before :id. */
  @Put("order")
  reorder(@CurrentWorkspace() ws: string, @Body() dto: ReorderLifecycleStagesDto) {
    return this.svc.reorder(ws, dto.keys);
  }

  @Patch(":id")
  update(@CurrentWorkspace() ws: string, @Param("id") id: string, @Body() dto: UpdateLifecycleStageDto) {
    return this.svc.update(ws, id, dto);
  }

  /** Archives (never deletes): contacts keep the key. */
  @Delete(":id")
  archive(@CurrentWorkspace() ws: string, @Param("id") id: string) {
    return this.svc.archive(ws, id);
  }
}

/** Per-contact lifecycle + blocking (contacts.update / contacts.view). */
@Controller("contacts")
export class ContactLifecycleController {
  constructor(private readonly svc: LifecycleStagesService) {}

  @Post(":id/lifecycle")
  async setLifecycle(
    @CurrentWorkspace() ws: string,
    @CurrentActor() actor: EventActor,
    @Param("id") id: string,
    @Body() dto: SetContactLifecycleDto,
  ) {
    const res = await this.svc.setContactLifecycle(ws, id, dto.key ?? null, actor, {
      conversationId: dto.conversationId ?? null,
    });
    return { ok: true, ...res };
  }

  @Get(":id/lifecycle-history")
  history(@CurrentWorkspace() ws: string, @Param("id") id: string, @Query("limit") limit?: string) {
    return this.svc.history(ws, id, { limit: limit ? Number(limit) || undefined : undefined });
  }

  @Post(":id/block")
  block(@CurrentWorkspace() ws: string, @CurrentActor() actor: EventActor, @Param("id") id: string) {
    return this.svc.block(ws, id, actor);
  }

  @Post(":id/unblock")
  unblock(@CurrentWorkspace() ws: string, @CurrentActor() actor: EventActor, @Param("id") id: string) {
    return this.svc.unblock(ws, id, actor);
  }
}
