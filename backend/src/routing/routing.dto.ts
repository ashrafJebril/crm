import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from "class-validator";
import { CATEGORY_OUTCOMES, CLOSING_NOTE_MODES, TEAM_ASSIGNMENT_MODES } from "./routing-constants";

export class CloseConversationDto {
  @IsOptional() @IsString() @MaxLength(100) categoryId?: string;
  @IsOptional() @IsString() @MaxLength(200) categoryName?: string;
  @IsOptional() @IsString() @MaxLength(4000) summary?: string;
}

export class SnoozeConversationDto {
  @IsISO8601() until!: string;
}

export class ConversationSettingsDto {
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsInt() autoCloseMinutes?: number | null;
  @IsOptional() @IsIn([...CLOSING_NOTE_MODES]) closingNoteMode?: string;
}

export class CreateClosingCategoryDto {
  @IsString() @IsNotEmpty() @MaxLength(100) name!: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(1000) description?: string | null;
  @IsOptional() @IsIn([...CATEGORY_OUTCOMES]) outcome?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(100) lostStageKey?: string | null;
  @IsOptional() @IsInt() position?: number;
}

export class UpdateClosingCategoryDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(100) name?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(1000) description?: string | null;
  @IsOptional() @IsIn([...CATEGORY_OUTCOMES]) outcome?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(100) lostStageKey?: string | null;
  @IsOptional() @IsInt() position?: number;
  @IsOptional() @IsBoolean() archived?: boolean;
}

export class CreateTeamDto {
  @IsString() @IsNotEmpty() @MaxLength(100) name!: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(1000) description?: string | null;
  @IsOptional() @IsIn([...TEAM_ASSIGNMENT_MODES]) assignmentMode?: string;
  @IsOptional() @IsBoolean() onlineOnly?: boolean;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsInt() maxOpen?: number | null;
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) userIds?: string[];
}

export class UpdateTeamDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(100) name?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(1000) description?: string | null;
  @IsOptional() @IsIn([...TEAM_ASSIGNMENT_MODES]) assignmentMode?: string;
  @IsOptional() @IsBoolean() onlineOnly?: boolean;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsInt() maxOpen?: number | null;
}

export class TeamMembersDto {
  @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) userIds!: string[];
}

/** `{ target: { type: "user", userId } | { type: "team", teamId, mode?, onlineOnly? } |
 *  { type: "workspace", mode?, onlineOnly? } | { type: "ai" } | { type: "unassign" } }` */
export class AssignConversationDto {
  @IsObject() target!: Record<string, unknown>;
}

export class AddCollaboratorDto {
  @IsString() @IsNotEmpty() userId!: string;
}
