import { Type } from "class-transformer";
import { IsIn, IsInt, IsObject, IsOptional, IsString, MaxLength, Min } from "class-validator";

export const TRIGGER_TYPES = [
  "contact_created",
  "message_received",
  "ticket_created",
  "ticket_stage_changed",
  "schedule",
  "webhook",
  "appointment_completed",
  // Sent by connected systems (hjz-v2) through /webhooks/hjz/sales.
  "sale_completed",
  // SP-24 lifecycle triggers.
  "appointment_confirmed",
  "appointment_cancelled",
  "appointment_reminder_due",
  "ticket_resolved",
  // respond.io parity triggers (backend/src/parity/parity-triggers.ts). Written
  // out (not spread) so the frontend catalog test can read this list.
  "conversation_opened",
  "conversation_closed",
  "contact_tag_updated",
  "contact_field_updated",
  "lifecycle_updated",
  "click_to_chat_ad",
  "order_created",
  "manual",
  "shortcut",
] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

/** SP-24: triggers only system (lifecycle) workflows use; never user-chosen. */
export const SYSTEM_ONLY_TRIGGER_TYPES = ["appointment_reminder_due"] as const;
/** What a user workflow may choose (create / update validation). */
export const USER_TRIGGER_TYPES = TRIGGER_TYPES.filter(
  (t) => !(SYSTEM_ONLY_TRIGGER_TYPES as readonly string[]).includes(t),
) as Exclude<TriggerType, (typeof SYSTEM_ONLY_TRIGGER_TYPES)[number]>[];

export class CreateWorkflowDto {
  @IsString() name!: string;
  @IsIn(USER_TRIGGER_TYPES) triggerType!: TriggerType;
  @IsOptional() @IsObject() triggerConfig?: Record<string, unknown>;
  @IsOptional() @IsObject() steps?: unknown;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsOptional() @IsObject() settings?: Record<string, unknown>;
}

export class UpdateWorkflowDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsIn(USER_TRIGGER_TYPES) triggerType?: TriggerType;
  @IsOptional() @IsObject() triggerConfig?: Record<string, unknown>;
  @IsOptional() @IsObject() steps?: unknown;
  @IsOptional() @IsString() @MaxLength(1000) description?: string | null;
  @IsOptional() @IsObject() settings?: Record<string, unknown>;
}

export class TestWorkflowDto {
  @IsOptional() @IsObject() payload?: Record<string, unknown>;
}

/** POST /workflows/:id/trigger — start a manual-trigger workflow for a contact. */
export class TriggerWorkflowDto {
  @IsString() contactId!: string;
  @IsOptional() @IsString() conversationId?: string;
  @IsOptional() @IsString() stepId?: string;
}

/** GET /workflows/:id/runs query. */
export class ListRunsQuery {
  @IsOptional() @IsString() contactId?: string;
  @IsOptional() @IsIn(["running", "waiting", "completed", "failed", "cancelled"]) status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
  @IsOptional() @IsIn(["1", "true"]) paged?: string;
}

/** Export document format (GET /workflows/:id/export, POST /workflows/import). */
export const EXPORT_FORMAT = "tkana.workflow";
export const EXPORT_SCHEMA_VERSION = 1;
export const MAX_EXPORT_BYTES = 400 * 1024;
