import { IsString, IsUrl, Matches, MaxLength, MinLength } from "class-validator";

/** POST /webhooks/samemha/order: one new order from the Samemha shop. */
export class SamemhaOrderDto {
  /** The shop's order number, e.g. `WYA-1042`; also the idempotency key. */
  @Matches(/^[A-Za-z0-9_-]{1,64}$/, { message: "orderNumber must be 1 to 64 of A-Z a-z 0-9 _ -" })
  orderNumber!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  customerName!: string;

  /** A one-line summary: items and total. */
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  summary!: string;

  /** The order's page in the shop's admin. */
  @IsUrl({ protocols: ["https", "http"], require_protocol: true, require_tld: false })
  @MaxLength(500)
  link!: string;
}
