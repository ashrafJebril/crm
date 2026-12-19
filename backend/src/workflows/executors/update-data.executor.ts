import { Injectable, Optional } from "@nestjs/common";
import { ContactsService } from "../../contacts/contacts.service";
import { CustomFieldsService } from "../../custom-fields/custom-fields.service";
import { PrismaService } from "../../prisma/prisma.service";
import { TicketsService } from "../../tickets/tickets.service";
import { FieldAssignment, STANDARD_CONTACT_FIELDS, UpdateDataConfig } from "../workflow-steps";
import { resolveVariables, RunContext } from "../workflow-variables";

/** Who the write is attributed to (the lifecycle history / timeline). */
export interface UpdateDataRunInfo {
  workflowId?: string | null;
  contactId?: string | null;
  conversationId?: string | null;
}

@Injectable()
export class UpdateDataExecutor {
  constructor(
    private readonly contacts: ContactsService,
    private readonly tickets: TicketsService,
    @Optional() private readonly customFields?: CustomFieldsService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  async execute(
    workspaceId: string,
    config: UpdateDataConfig,
    context: RunContext,
    run: UpdateDataRunInfo = {},
  ): Promise<Record<string, unknown>> {
    switch (config.operation) {
      case "add_tag":
      case "remove_tag": {
        const contactId = this.requireContactId(context, run);
        const contact = await this.contacts.get(workspaceId, contactId);
        const tag = resolveVariables(config.tag, context).trim();
        const nextTags =
          config.operation === "add_tag"
            ? Array.from(new Set([...contact.tags, tag]))
            : contact.tags.filter((t: string) => t !== tag);
        await this.contacts.update(workspaceId, contactId, { tags: nextTags }, this.writeOpts(run));
        return { tags: nextTags };
      }
      case "move_ticket_stage": {
        const ticketId = this.requireTicketId(context);
        const updated = await this.tickets.moveTicket(workspaceId, ticketId, { stageId: config.stageId });
        return { stageId: updated.stageId };
      }
      case "update_contact_field":
        return this.updateFields(workspaceId, config, context, run);
    }
  }

  /**
   * Parity: several assignments, standard and custom fields, each value
   * resolved through {{variables}} (the legacy single {field, value} too).
   */
  private async updateFields(
    workspaceId: string,
    config: Extract<UpdateDataConfig, { operation: "update_contact_field" }>,
    context: RunContext,
    run: UpdateDataRunInfo,
  ): Promise<Record<string, unknown>> {
    const contactId = this.requireContactId(context, run);
    const list: FieldAssignment[] = config.fields?.length
      ? config.fields
      : config.field
        ? [{ field: config.field, value: config.value ?? "" }]
        : [];
    const standard: Record<string, string> = {};
    const custom: Array<{ key: string; value: string }> = [];
    for (const a of list) {
      const field = a.field.trim();
      if (!field) continue;
      const value = resolveVariables(a.value ?? "", context);
      if (!field.startsWith("custom:") && (STANDARD_CONTACT_FIELDS as readonly string[]).includes(field)) standard[field] = value;
      else custom.push({ key: field.replace(/^custom:/, ""), value });
    }

    const out: Record<string, unknown> = {};
    if (Object.keys(standard).length) {
      await this.contacts.update(workspaceId, contactId, standard, this.writeOpts(run));
      Object.assign(out, standard);
    }
    if (custom.length) {
      if (!this.customFields || !this.prisma) throw new Error("Custom fields are not available");
      const defs = await this.prisma.customFieldDef.findMany({
        where: { workspaceId, entity: "contact", key: { in: custom.map((c) => c.key) }, archivedAt: null },
        select: { id: true, key: true, type: true },
      });
      const byKey = new Map(defs.map((d) => [d.key, d]));
      const values: Record<string, unknown> = {};
      for (const c of custom) {
        const def = byKey.get(c.key);
        if (!def) throw new Error(`Unknown contact field "${c.key}"`);
        values[def.id] = coerceCustomValue(def.type, c.value);
        out[c.key] = values[def.id];
      }
      await this.customFields.setForContact(workspaceId, contactId, values);
    }
    return out;
  }

  private writeOpts(run: UpdateDataRunInfo) {
    return { actor: { type: "workflow" as const, id: run.workflowId ?? null }, conversationId: run.conversationId ?? null };
  }

  private requireContactId(context: RunContext, run: UpdateDataRunInfo): string {
    const contact = context.trigger.contact as { id?: string } | undefined;
    const id = contact?.id ?? run.contactId;
    if (!id) throw new Error("Update CRM Data step needs a contact in the trigger context");
    return id;
  }

  private requireTicketId(context: RunContext): string {
    const ticket = context.trigger.ticket as { id?: string } | undefined;
    if (!ticket?.id) throw new Error("Update CRM Data step needs a ticket in the trigger context");
    return ticket.id;
  }
}

/** A resolved string → the custom field's stored JSON type ("" clears the value). */
export function coerceCustomValue(type: string, value: string): unknown {
  const v = value.trim();
  if (v === "") return null;
  if (type === "boolean") {
    const l = v.toLowerCase();
    if (["true", "yes", "1", "نعم"].includes(l)) return true;
    if (["false", "no", "0", "لا"].includes(l)) return false;
    return v; // validateValue rejects it with a clear message
  }
  if (type === "date" && /^\d{4}-\d{2}-\d{2}T/.test(v)) return v.slice(0, 10);
  return v; // number: validateValue parses digits (Arabic-Indic too)
}
