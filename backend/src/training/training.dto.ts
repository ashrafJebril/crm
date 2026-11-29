import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from "class-validator";

export const FLAG_STATUSES = ["open", "trained", "dismissed", "promoted"] as const;

export class CreateFlagDto {
  @IsString() @MinLength(1) @MaxLength(64) messageId!: string;
  @IsOptional() @IsString() @MaxLength(1000) reason?: string;
}

export class ListFlagsQueryDto {
  @IsOptional() @IsIn(FLAG_STATUSES as unknown as string[]) status?: string;
}

export class TrainFlagDto {
  @IsString() @MinLength(1) @MaxLength(4000) correctReply!: string;
}

export class UpdateCorrectionDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(1000) rule?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(4000) correctReply?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
}
