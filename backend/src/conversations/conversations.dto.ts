import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from "class-validator";

const CHANNELS = ["whatsapp", "instagram", "facebook", "tiktok", "webchat"] as const;
export const STATUSES = ["human", "pending_customer", "resolved", "closed", "spam"] as const;
const FROMS = ["them", "human"] as const;

export class CreateConversationDto {
  @IsString() @IsNotEmpty() contactId!: string;
  @IsIn([...CHANNELS]) channel!: (typeof CHANNELS)[number];
  @IsIn([...STATUSES]) status!: (typeof STATUSES)[number];
  @IsString() preview!: string;
  @IsString() lastAt!: string;
  @IsIn([...FROMS]) lastFrom!: (typeof FROMS)[number];
  @IsString() intent!: string;
  @IsNumber() confidence!: number;
  @IsOptional() @IsBoolean() pinned?: boolean;
  @IsOptional() @IsBoolean() escalated?: boolean;
}

export class UpdateConversationDto {
  @IsOptional() @IsIn([...STATUSES]) status?: (typeof STATUSES)[number];
  @IsOptional() @IsBoolean() pinned?: boolean;
  @IsOptional() @IsBoolean() escalated?: boolean;
  @IsOptional() @IsNumber() unread?: number;
  @IsOptional() @IsBoolean() aiEnabled?: boolean;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() assigneeId?: string | null;
  @IsOptional() @IsString() @MaxLength(500) escalateReason?: string;
  @IsOptional() @IsInt() version?: number;
  /** respond.io parity: closing notes when `status` closes the conversation. */
  @IsOptional() @IsString() @MaxLength(100) closingCategoryId?: string;
  @IsOptional() @IsString() @MaxLength(4000) closingSummary?: string;
}

export class CreateMessageDto {
  @IsIn([...FROMS]) from!: (typeof FROMS)[number];
  @IsString() body!: string;
  @IsOptional() @IsString() attach?: string;
}

/** SP-19 `POST /conversations/:id/send`: a text reply through the channel's
 *  transport (Telegram, web chat). Zernio/Meta keep their own routes. */
export class SendViaChannelDto {
  @IsString() @IsNotEmpty() @MaxLength(4096) body!: string;
}
