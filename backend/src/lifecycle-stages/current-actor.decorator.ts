import { createParamDecorator, ExecutionContext, UnauthorizedException } from "@nestjs/common";
import type { EventActor } from "../conversation-events/conversation-events.service";

/** The requester as a timeline/history actor: an API-key request is "api", else "user". */
export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): EventActor => {
  const u = ctx.switchToHttp().getRequest<{ user?: { sub?: string; apiKeyId?: string } }>().user;
  if (!u?.sub) throw new UnauthorizedException("No user");
  return { type: u.apiKeyId ? "api" : "user", id: u.sub };
});
