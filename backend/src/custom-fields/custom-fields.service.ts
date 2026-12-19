import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { isEmail, isURL } from "class-validator";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { normalizeDigits } from "../contacts/contact-name";
import { CreateCustomFieldDto, UpdateCustomFieldDto } from "./custom-fields.dto";
import { latinKey, uniqueKey } from "../lifecycle-stages/latin-key";
import { emitTrigger } from "../parity/parity-triggers";
import { loadTriggerContact } from "../contacts/trigger-contact";

/** Custom field keys: latin, start with a letter, up to 80 characters. */
export const FIELD_KEY_RE = /^[a-z][a-z0-9_]{0,79}$/;
const FIELD_KEY_MAX = 80;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export type FieldOp = "eq" | "contains" | "gt" | "lt" | "set" | "unset";

export function slugify(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function cleanOptions(options: unknown): string[] {
  if (!Array.isArray(options)) throw new BadRequestException("options required");
  const out = options.map((o) => (typeof o === "string" ? o.trim() : ""));
  if (out.some((o) => !o)) throw new BadRequestException("options must be non-empty strings");
  if (out.length < 1 || out.length > 50) throw new BadRequestException("options must have 1-50 items");
  if (new Set(out).size !== out.length) throw new BadRequestException("options must be unique");
  return out;
}

/**
 * Contact filter on a custom field (consumed by the contact list filter).
 * Values are stored as JSON scalars: text/select -> string, number -> number,
 * date -> "YYYY-MM-DD" string, boolean -> boolean.
 * Operators per type:
 *  - set / unset (all types): fieldValues some / none for the defId.
 *  - text:    eq (Json equals), contains (Json string_contains; CASE-SENSITIVE, Prisma
 *             has no `mode` for Json filters).
 *  - select:  eq only.      - boolean: eq only ("true"/"false"); "false" also
 *             matches contacts with no value row.
 *  - number:  eq, gt, lt (Json comparison; value parsed after normalizeDigits).
 *  - date:    eq, gt, lt (jsonb string comparison; ISO dates sort lexically).
 * An unsupported operator for the type throws BadRequestException.
 * Root-scalar Json filters are used without `path` (a Json path of [] is not valid in Prisma).
 */
export function fieldWhere(
  def: { id: string; type: string },
  op: FieldOp,
  value?: string,
): Prisma.ContactWhereInput {
  const defId = def.id;
  if (op === "set") return { fieldValues: { some: { defId } } };
  if (op === "unset") return { fieldValues: { none: { defId } } };
  if (value === undefined) throw new BadRequestException("value required");
  const bad = () => new BadRequestException(`operator ${op} not supported for ${def.type}`);
  const some = (v: Prisma.JsonNullableFilter): Prisma.ContactWhereInput => ({
    fieldValues: { some: { defId, value: v as Prisma.JsonFilter } },
  });
  switch (def.type) {
    case "text":
    case "email":
    case "url":
      if (op === "eq") return some({ equals: def.type === "email" ? value.trim().toLowerCase() : value });
      if (op === "contains") return some({ string_contains: value });
      throw bad();
    case "time":
      if (!TIME_RE.test(value)) throw new BadRequestException("invalid time");
      if (op === "eq") return some({ equals: value });
      if (op === "gt") return some({ gt: value });
      if (op === "lt") return some({ lt: value });
      throw bad();
    case "select":
      if (op === "eq") return some({ equals: value });
      throw bad();
    case "boolean":
      if (op !== "eq") throw bad();
      if (value !== "true" && value !== "false") throw new BadRequestException("invalid boolean");
      if (value === "true") return some({ equals: true });
      // "is No" includes contacts with no value row (an unticked checkbox).
      return { OR: [some({ equals: false }), { fieldValues: { none: { defId } } }] };
    case "number": {
      const n = Number(normalizeDigits(value));
      if (!Number.isFinite(n)) throw new BadRequestException("invalid number");
      if (op === "eq") return some({ equals: n });
      if (op === "gt") return some({ gt: n });
      if (op === "lt") return some({ lt: n });
      throw bad();
    }
    case "date":
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequestException("invalid date");
      if (op === "eq") return some({ equals: value });
      if (op === "gt") return some({ gt: value });
      if (op === "lt") return some({ lt: value });
      throw bad();
    default:
      throw bad();
  }
}

/** Pure per-type value validator (also used by contact import); throws BadRequestException. */
export function validateValue(
  def: { type: string; options: unknown; key: string },
  v: unknown,
): Prisma.InputJsonValue {
  const fail = (m: string) => new BadRequestException(`${def.key}: ${m}`);
  switch (def.type) {
    case "text":
      if (typeof v !== "string") throw fail("must be a string");
      if (v.length > 2000) throw fail("too long (max 2000)");
      return v;
    case "number": {
      const n =
        typeof v === "number"
          ? v
          : typeof v === "string" && v.trim()
            ? Number(normalizeDigits(v.trim()))
            : NaN;
      if (!Number.isFinite(n)) throw fail("must be a finite number");
      return n;
    }
    case "date": {
      if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw fail("must be YYYY-MM-DD");
      const d = new Date(`${v}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw fail("invalid date");
      return v;
    }
    case "select":
      if (typeof v !== "string" || !Array.isArray(def.options) || !(def.options as string[]).includes(v))
        throw fail("not one of the options");
      return v;
    case "boolean":
      if (typeof v !== "boolean") throw fail("must be a boolean");
      return v;
    case "email": {
      if (typeof v !== "string") throw fail("must be a string");
      const e = v.trim().toLowerCase();
      if (e.length > 254 || !isEmail(e)) throw fail("must be an email");
      return e;
    }
    case "url": {
      if (typeof v !== "string") throw fail("must be a string");
      const u = v.trim();
      if (u.length > 2000 || !isURL(u, { require_protocol: true, protocols: ["http", "https"] })) {
        throw fail("must be a URL starting with http:// or https://");
      }
      return u;
    }
    case "time": {
      // 24h "HH:MM"; Arabic digits accepted, "9:05" padded.
      if (typeof v !== "string") throw fail("must be HH:MM");
      const t = normalizeDigits(v.trim()).replace(/^(\d):/, "0$1:");
      if (!TIME_RE.test(t)) throw fail("must be HH:MM (24h)");
      return t;
    }
    default:
      throw fail("unknown type");
  }
}

@Injectable()
export class CustomFieldsService {
  constructor(
    private readonly prisma: PrismaService,
    // respond.io parity: `contact_field_updated` workflow trigger (absent in hand-built specs).
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  list(workspaceId: string, includeArchived = false) {
    return this.prisma.customFieldDef.findMany({
      where: { workspaceId, entity: "contact", ...(includeArchived ? {} : { archivedAt: null }) },
      orderBy: [{ order: "asc" }, { createdAt: "asc" }],
    });
  }

  async create(workspaceId: string, dto: CreateCustomFieldDto) {
    let options: string[] | undefined;
    if (dto.type === "select") options = cleanOptions(dto.options);
    else if (dto.options?.length) throw new BadRequestException("options only for select");

    const existing = await this.prisma.customFieldDef.findMany({
      where: { workspaceId, entity: "contact" },
      select: { key: true },
    });
    const keys = new Set(existing.map((e: { key: string }) => e.key));
    let key: string;
    if (dto.key !== undefined && dto.key !== null && dto.key !== "") {
      if (!FIELD_KEY_RE.test(dto.key)) {
        throw new BadRequestException("key must be lowercase latin letters, digits or _ and start with a letter");
      }
      if (keys.has(dto.key)) throw new ConflictException({ message: "A field with this key exists", code: "custom_fields.key_taken" });
      key = dto.key;
    } else {
      // Arabic labels are transliterated ("المدينة" → "almdyna"); field_N when nothing usable is left.
      const base =
        latinKey(dto.label, "f", FIELD_KEY_MAX) || latinKey(dto.labelAr, "f", FIELD_KEY_MAX) || `field_${existing.length + 1}`;
      key = uniqueKey(base, keys, FIELD_KEY_MAX);
    }

    return this.prisma.customFieldDef.create({
      data: {
        workspaceId,
        entity: "contact",
        key,
        label: dto.label.trim(),
        labelAr: dto.labelAr.trim(),
        type: dto.type,
        options: options ?? Prisma.JsonNull,
        order: existing.length,
      },
    });
  }

  private async getDef(workspaceId: string, id: string) {
    const def = await this.prisma.customFieldDef.findFirst({ where: { id, workspaceId, archivedAt: null } });
    if (!def) throw new NotFoundException("Field not found");
    return def;
  }

  async update(workspaceId: string, id: string, dto: UpdateCustomFieldDto) {
    const def = await this.getDef(workspaceId, id);
    if (dto.type !== undefined && dto.type !== def.type) throw new BadRequestException("type is immutable");
    const data: Prisma.CustomFieldDefUpdateManyMutationInput = {};
    if (dto.label !== undefined) data.label = dto.label;
    if (dto.labelAr !== undefined) data.labelAr = dto.labelAr;
    if (dto.order !== undefined) data.order = dto.order;
    if (dto.options !== undefined) {
      if (def.type !== "select") throw new BadRequestException("options only for select");
      data.options = cleanOptions(dto.options);
    }
    await this.prisma.customFieldDef.updateMany({ where: { id, workspaceId }, data });
    return this.getDef(workspaceId, id);
  }

  async deletePreview(workspaceId: string, id: string) {
    await this.getDef(workspaceId, id);
    return { valueCount: await this.prisma.customFieldValue.count({ where: { defId: id } }) };
  }

  /** Soft delete: archives the def and keeps all stored values. */
  async remove(workspaceId: string, id: string) {
    await this.getDef(workspaceId, id);
    const valueCount = await this.prisma.customFieldValue.count({ where: { defId: id } });
    await this.prisma.customFieldDef.updateMany({
      where: { id, workspaceId },
      data: { archivedAt: new Date() },
    });
    return { ok: true, valueCount };
  }

  private async assertContact(workspaceId: string, contactId: string) {
    const c = await this.prisma.contact.findFirst({
      where: { id: contactId, workspaceId },
      select: { id: true },
    });
    if (!c) throw new NotFoundException("contact not found");
  }

  async getForContact(workspaceId: string, contactId: string) {
    await this.assertContact(workspaceId, contactId);
    return this.readList(workspaceId, contactId);
  }

  private async readList(workspaceId: string, contactId: string) {
    const defs = await this.list(workspaceId, false);
    const vals = await this.prisma.customFieldValue.findMany({
      where: { contactId, defId: { in: defs.map((d: { id: string }) => d.id) } },
    });
    const byDef = new Map<string, unknown>(
      vals.map((v: { defId: string; value: unknown }) => [v.defId, v.value]),
    );
    return defs.map((d: any) => ({
      defId: d.id,
      key: d.key,
      label: d.label,
      labelAr: d.labelAr,
      type: d.type,
      options: d.options ?? null,
      value: byDef.has(d.id) ? byDef.get(d.id) : null,
    }));
  }

  async setForContact(
    workspaceId: string,
    contactId: string,
    values: Record<string, unknown>,
    opts: { emitTriggers?: boolean } = {},
  ) {
    await this.assertContact(workspaceId, contactId);
    const ids = Object.keys(values ?? {});
    const defs = ids.length
      ? await this.prisma.customFieldDef.findMany({
          where: { workspaceId, id: { in: ids }, archivedAt: null },
        })
      : [];
    const defMap = new Map<string, any>(defs.map((d: any) => [d.id, d]));
    const before = ids.length
      ? ((await this.prisma.customFieldValue.findMany({ where: { contactId, defId: { in: ids } } })) ?? [])
      : [];
    const oldByDef = new Map<string, unknown>(before.map((v: { defId: string; value: unknown }) => [v.defId, v.value]));
    const changes: Array<{ key: string; value: unknown; oldValue: unknown }> = [];
    const ops: Prisma.PrismaPromise<unknown>[] = [];
    for (const id of ids) {
      const def = defMap.get(id);
      if (!def) throw new NotFoundException(`field ${id} not found`);
      const v = values[id];
      const oldValue = oldByDef.has(id) ? oldByDef.get(id) : null;
      if (v === null) {
        if (oldValue !== null) changes.push({ key: def.key, value: null, oldValue });
        ops.push(this.prisma.customFieldValue.deleteMany({ where: { defId: id, contactId } }));
      } else {
        const value = validateValue(def, v);
        if (JSON.stringify(value) !== JSON.stringify(oldValue)) changes.push({ key: def.key, value, oldValue });
        ops.push(
          this.prisma.customFieldValue.upsert({
            where: { defId_contactId: { defId: id, contactId } },
            create: { defId: id, contactId, value },
            update: { value },
          }),
        );
      }
    }
    if (ops.length) await this.prisma.$transaction(ops);
    if (opts.emitTriggers !== false) await this.emitFieldTriggers(workspaceId, contactId, changes);
    return this.readList(workspaceId, contactId);
  }

  /** After commit: one `contact_field_updated` per field whose value really changed. */
  private async emitFieldTriggers(
    workspaceId: string,
    contactId: string,
    changes: Array<{ key: string; value: unknown; oldValue: unknown }>,
  ): Promise<void> {
    if (!this.events || !changes.length) return;
    const contact = (await loadTriggerContact(this.prisma, workspaceId, contactId)) ?? { id: contactId };
    for (const c of changes) {
      emitTrigger(this.events, workspaceId, "contact_field_updated", {
        contact,
        field: c.key,
        value: c.value,
        oldValue: c.oldValue,
      });
    }
  }
}
