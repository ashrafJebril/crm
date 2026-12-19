import { Transform } from "class-transformer";
import { IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, Length, Matches } from "class-validator";

export const FIELD_TYPES = ["text", "number", "date", "select", "boolean", "email", "url", "time"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class CreateCustomFieldDto {
  @Transform(trim) @IsString() @Length(1, 80) label!: string;
  @Transform(trim) @IsString() @Length(1, 80) labelAr!: string;
  @IsIn([...FIELD_TYPES]) type!: FieldType;
  @IsOptional() @IsArray() @IsString({ each: true }) options?: string[];
  /** Optional explicit latin key (workflows/API/imports reference it); auto-generated when omitted. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(/^[a-z][a-z0-9_]{0,79}$/, { message: "key must be lowercase latin letters, digits or _ and start with a letter" })
  key?: string;
}

export class UpdateCustomFieldDto {
  @IsOptional() @Transform(trim) @IsString() @Length(1, 80) label?: string;
  @IsOptional() @Transform(trim) @IsString() @Length(1, 80) labelAr?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) options?: string[];
  @IsOptional() @IsInt() order?: number;
  // Present only so the service can reject it with a clear 400 (type is immutable).
  @IsOptional() @IsString() type?: string;
}

export class SetContactFieldsDto {
  @IsObject() values!: Record<string, unknown>;
}
