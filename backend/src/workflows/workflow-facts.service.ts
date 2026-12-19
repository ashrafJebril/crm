import { Injectable } from "@nestjs/common";
import { isClosedStatus } from "../routing/routing-constants";
import { PrismaService } from "../prisma/prisma.service";
import { BranchCondition, BranchFacts, factsNeeded } from "./workflow-branch";

function parseTags(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === "string");
  if (typeof raw !== "string") return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Loads the LIVE contact / conversation data a branch, exit condition or
 * generic condition reads (respond.io evaluates against current data, not
 * the trigger snapshot). Only the pieces the conditions need are loaded.
 */
@Injectable()
export class WorkflowFactsService {
  constructor(private readonly prisma: PrismaService) {}

  async load(
    workspaceId: string,
    subjects: { contactId: string | null; conversationId: string | null },
    context: Record<string, unknown>,
    conditions: BranchCondition[],
    now: Date = new Date(),
  ): Promise<BranchFacts> {
    const need = factsNeeded(conditions);
    const facts: BranchFacts = { context, contact: null, conversation: null, lastChannel: null, now };
    let contactId = subjects.contactId;

    if (need.conversation) {
      const conv = subjects.conversationId
        ? await this.prisma.conversation.findFirst({ where: { id: subjects.conversationId, workspaceId } })
        : contactId
          ? await this.prisma.conversation.findFirst({ where: { workspaceId, contactId }, orderBy: { updatedAt: "desc" } })
          : null;
      if (conv) {
        contactId ??= conv.contactId;
        const [lastIn, lastOut, assignee] = await Promise.all([
          conv.lastIncomingAt
            ? Promise.resolve({ createdAt: conv.lastIncomingAt })
            : this.prisma.message.findFirst({ where: { workspaceId, conversationId: conv.id, from: "them" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
          this.prisma.message.findFirst({ where: { workspaceId, conversationId: conv.id, from: { not: "them" } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
          conv.assigneeId ? this.prisma.user.findUnique({ where: { id: conv.assigneeId }, select: { status: true } }) : Promise.resolve(null),
        ]);
        const snoozed = !!conv.snoozedUntil && conv.snoozedUntil.getTime() > now.getTime();
        facts.conversation = {
          status: isClosedStatus(conv.status) ? "closed" : snoozed ? "snoozed" : "open",
          assigneeId: conv.assigneeId ?? null,
          assigneeOnline: (assignee as { status?: string } | null)?.status === "online",
          channel: conv.channel ?? null,
          lastIncomingAt: lastIn?.createdAt ?? null,
          lastOutgoingAt: lastOut?.createdAt ?? null,
        };
      }
      if (contactId) {
        const last = await this.prisma.conversation.findFirst({
          where: { workspaceId, contactId },
          orderBy: [{ lastIncomingAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }],
          select: { channel: true },
        });
        facts.lastChannel = last?.channel ?? facts.conversation?.channel ?? null;
      }
    }

    if (need.contact && contactId) {
      const contact = await this.prisma.contact.findFirst({
        where: { id: contactId, workspaceId },
        include: { fieldValues: { include: { def: { select: { key: true, archivedAt: true } } } } },
      });
      if (contact) {
        const fields: Record<string, unknown> = {};
        for (const fv of (contact as { fieldValues?: Array<{ value: unknown; def: { key: string; archivedAt: Date | null } }> }).fieldValues ?? []) {
          if (!fv.def.archivedAt) fields[fv.def.key] = fv.value;
        }
        const c = contact as unknown as Record<string, unknown>;
        for (const k of ["name", "firstName", "lastName", "email", "phone", "industry", "source", "value", "lifecycle", "createdAt", "marketingOptOut"]) {
          if (c[k] !== undefined) fields[k] = c[k];
        }
        facts.contact = { fields, tags: parseTags(c.tags), lifecycle: (c.lifecycle as string | null) ?? null };
      }
    }
    return facts;
  }
}
