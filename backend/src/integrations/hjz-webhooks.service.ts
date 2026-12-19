import { BadRequestException, ForbiddenException, Injectable, Logger, Optional } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import * as crypto from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";
import { LifecycleStagesService } from "../lifecycle-stages/lifecycle-stages.service";
import { WORKFLOW_TRIGGER_EVENT, WorkflowTriggerEvent } from "../workflows/workflow-events";
import type { HjzClientWebhookDto, HjzSaleWebhookDto, HjzSegmentWebhookDto } from "./hjz-webhooks.dto";

/** Meta caps template variables; leave room for the rest of the message. */
const MAX_ITEMS_TEXT = 600;

/**
 * Inbound client-sync webhook from hjz-v2.
 *
 * hjz POSTs every client create/update/delete here with an
 * `x-marketing-secret` header. We verify the secret in constant time, resolve
 * the hjz tenant → tkana Workspace (lazy-creating it so sync works even
 * before anyone has logged in via SSO), then upsert a Contact row tagged by
 * (workspaceId, externalSource="hjz", externalId=hjz client id) — the
 * existing composite unique on Contact handles the dedupe.
 *
 * Deletions soft-update the lifecycle to "churned"; we don't destroy the row
 * so any linked conversations/tickets stay valid. Re-upserts on a later
 * `client.upserted` flip the lifecycle back to "customer".
 */
@Injectable()
export class HjzWebhooksService {
  private readonly logger = new Logger(HjzWebhooksService.name);
  private static readonly SOURCE = "hjz";

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly events?: EventEmitter2,
    // respond.io parity: lifecycle changes from HJZ are recorded (actor "system").
    @Optional() private readonly lifecycle?: LifecycleStagesService,
  ) {}

  /** A sync-driven lifecycle change: history + timeline + trigger when stages are available. */
  private async syncLifecycle(workspaceId: string, contactId: string, key: string): Promise<void> {
    if (this.lifecycle) {
      await this.lifecycle.setContactLifecycle(workspaceId, contactId, key, { type: "system" }, { createMissing: true });
      return;
    }
    await this.prisma.contact.update({ where: { id: contactId }, data: { lifecycle: key } });
  }

  /**
   * A completed (fully paid) hjz sale → `sale_completed` workflows, so the
   * customer can get a WhatsApp receipt or thank-you.
   *
   * Only tenants that already have a CRM workspace and clients that already
   * map to a contact are handled; anything else is acknowledged and skipped
   * (200, never an error) so hjz doesn't retry forever. hjz may redeliver, so
   * a sale that already started real runs is ignored.
   */
  async handleSale(body: HjzSaleWebhookDto): Promise<{ ok: true; matched: boolean; reason?: string; duplicate?: boolean }> {
    const { sale } = body;
    const workspace = await this.prisma.workspace.findUnique({
      where: { externalTenantId: sale.tenantId },
      select: { id: true },
    });
    if (!workspace) return { ok: true, matched: false, reason: "unknown tenant" };
    if (!sale.client) return { ok: true, matched: false, reason: "no client" };

    const contact = await this.findLinkedContact(workspace.id, sale.client.id, sale.client.phone);
    if (!contact) {
      this.logger.log(`sale ${sale.id}: hjz client ${sale.client.id} has no CRM contact, skipping`);
      return { ok: true, matched: false, reason: "unknown client" };
    }

    const already = await this.prisma.workflowRun.findFirst({
      where: { workspaceId: workspace.id, isTest: false, context: { path: ["trigger", "sale", "id"], equals: sale.id } },
      select: { id: true },
    });
    if (already) return { ok: true, matched: true, duplicate: true };

    let itemsText = sale.items.map((i) => `${i.name} ×${i.quantity} (${i.total})`).join(" · ");
    if (itemsText.length > MAX_ITEMS_TEXT) itemsText = `${itemsText.slice(0, MAX_ITEMS_TEXT - 1).trimEnd()}…`;

    this.events?.emit(WORKFLOW_TRIGGER_EVENT, {
      workspaceId: workspace.id,
      triggerType: "sale_completed",
      payload: {
        contact: { id: contact.id, name: contact.name, phone: contact.phone },
        sale: {
          id: sale.id,
          receiptNumber: sale.receiptNumber ?? (sale.number !== undefined ? String(sale.number) : sale.id),
          total: sale.total,
          paid: sale.paid ?? sale.total,
          currency: sale.currency ?? "",
          date: sale.saleDate ?? "",
          branch: sale.branchName ?? "",
          itemCount: sale.items.length,
          itemsText,
        },
      },
    } satisfies WorkflowTriggerEvent);
    return { ok: true, matched: true };
  }

  /** Constant-time compare of the shared webhook secret. */
  verifySecret(provided: string | undefined): void {
    const expected = process.env.HJZ_WEBHOOK_SECRET;
    if (!expected) {
      throw new ForbiddenException(
        "Webhook receiver not configured (HJZ_WEBHOOK_SECRET unset)",
      );
    }
    const a = Buffer.from(provided ?? "");
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new ForbiddenException("Invalid webhook secret");
    }
  }

  async handle(body: HjzClientWebhookDto): Promise<{ ok: true }> {
    const { event, client } = body;

    // Resolve (or lazily create) the Workspace mirror for this hjz tenant so
    // sync works even before anyone has SSO'd in. Idempotent.
    const workspace = await this.prisma.workspace.upsert({
      where: { externalTenantId: client.tenantId },
      update: {},
      create: {
        name: `HJZ ${client.tenantId.slice(0, 8)}`,
        slug: await this.allocateSlug(`hjz-${client.tenantId}`),
        externalTenantId: client.tenantId,
      },
    });

    const existing = await this.findLinkedContact(workspace.id, client.id, client.phone);

    // Deletion (event or implicit via deletedAt) or a consent opt-out →
    // soft-flip lifecycle to "churned". Linked conversations/tickets remain valid.
    if (event === "client.deleted" || event === "client.opted_out" || client.deletedAt) {
      if (existing) await this.syncLifecycle(workspace.id, existing.id, "churned");
      this.logger.debug(
        `hjz client ${client.id} → churned in workspace ${workspace.id}`,
      );
      return { ok: true };
    }

    const tagsJson = JSON.stringify(client.tags ?? []);

    if (existing && existing.externalSource !== HjzWebhooksService.SOURCE) {
      // A CRM-born contact linked to this client (pushed from here, or matched
      // by phone): hjz owns name/phone/tags, but the CRM keeps its own source,
      // industry and lifecycle — only a block in hjz carries over.
      await this.prisma.contact.update({
        where: { id: existing.id },
        data: {
          hjzClientId: client.id,
          name: client.name,
          phone: client.phone ?? null,
          tags: tagsJson,
          ...(client.blocked && !this.lifecycle ? { lifecycle: "blocked" } : {}),
        },
      });
      if (client.blocked && this.lifecycle) await this.syncLifecycle(workspace.id, existing.id, "blocked");
    } else {
      const data = {
        workspaceId: workspace.id,
        externalSource: HjzWebhooksService.SOURCE,
        externalId: client.id,
        hjzClientId: client.id,
        name: client.name,
        phone: client.phone ?? null,
        industry: "—",
        lifecycle: client.blocked ? "blocked" : "customer",
        source: HjzWebhooksService.SOURCE,
        tags: tagsJson,
        lastSeen: "now",
      };
      if (existing && this.lifecycle) {
        const { lifecycle, ...rest } = data;
        await this.prisma.contact.update({ where: { id: existing.id }, data: rest });
        await this.syncLifecycle(workspace.id, existing.id, lifecycle);
      } else if (existing) {
        await this.prisma.contact.update({ where: { id: existing.id }, data });
      } else {
        await this.prisma.contact.create({ data });
      }
    }

    this.logger.debug(
      `hjz client ${client.id} → ${existing ? "updated" : "created"} in workspace ${workspace.id}`,
    );
    return { ok: true };
  }

  /** Handle inbound segment events from hjz-v2 (upsert / delete). */
  async handleSegment(body: HjzSegmentWebhookDto): Promise<{ ok: true }> {
    const { event, segment } = body;

    // Segments only mirror into a workspace that already exists — hjz pushes
    // every tenant's segments nightly, and a tenant with no CRM presence (no
    // SSO login, no synced client) must not get a workspace created for it.
    const workspace = await this.prisma.workspace.findUnique({
      where: { externalTenantId: segment.tenantId },
      select: { id: true },
    });
    if (!workspace) return { ok: true };

    if (event === "segment.deleted") {
      const existing = await this.prisma.segment.findFirst({
        where: {
          workspaceId: workspace.id,
          origin: "hjz",
          externalId: segment.id,
        },
        select: { id: true },
      });
      if (existing) {
        await this.prisma.segment.delete({ where: { id: existing.id } });
      }
      return { ok: true };
    }

    // event === "segment.upserted"
    if (!segment.name) {
      throw new BadRequestException("segment.name is required for segment.upserted");
    }
    const externalRules =
      segment.rules != null ? JSON.stringify(segment.rules) : null;

    const existing = await this.prisma.segment.findFirst({
      where: {
        workspaceId: workspace.id,
        origin: "hjz",
        externalId: segment.id,
      },
      select: { id: true },
    });

    const data = {
      workspaceId: workspace.id,
      name: segment.name as string,
      origin: "hjz",
      externalId: segment.id as string,
      externalRules,
      lastSyncedAt: new Date(),
      filter: "{}",
    };

    const seg = existing
      ? await this.prisma.segment.update({ where: { id: existing.id }, data })
      : await this.prisma.segment.create({ data });

    // Resolve hjz client ids → CRM contacts in this workspace.
    const clientIds: string[] = Array.isArray(segment.clientIds)
      ? segment.clientIds
      : [];
    const contacts = await this.prisma.contact.findMany({
      where: {
        workspaceId: workspace.id,
        hjzClientId: { in: clientIds },
      },
      select: { id: true },
    });

    // Replace membership set atomically: delete-all then create-many.
    await this.prisma.segmentMember.deleteMany({ where: { segmentId: seg.id } });
    await this.prisma.segmentMember.createMany({
      data: contacts.map((c) => ({ segmentId: seg.id, contactId: c.id })),
      skipDuplicates: true,
    });

    this.logger.debug(
      `hjz segment ${segment.id} → ${existing ? "updated" : "created"} in workspace ${workspace.id}`,
    );
    return { ok: true };
  }

  /**
   * The contact this hjz client maps to: its link (hjzClientId), the legacy
   * webhook key for rows written before the link column, and finally an
   * unlinked contact with the same phone — so a customer who already exists
   * in the CRM is linked, not duplicated.
   */
  private async findLinkedContact(workspaceId: string, clientId: string, phone?: string | null) {
    const select = { id: true, externalSource: true, name: true, phone: true } as const;
    return (
      (await this.prisma.contact.findFirst({ where: { workspaceId, hjzClientId: clientId }, select })) ??
      (await this.prisma.contact.findFirst({
        where: { workspaceId, externalSource: HjzWebhooksService.SOURCE, externalId: clientId },
        select,
      })) ??
      (phone
        ? await this.prisma.contact.findFirst({
            where: { workspaceId, hjzClientId: null, phone },
            orderBy: { createdAt: "asc" },
            select,
          })
        : null)
    );
  }

  /** Mirror of WorkspacesService slug allocation — guarantees a unique slug. */
  private async allocateSlug(seed: string): Promise<string> {
    const base =
      seed
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || "workspace";
    let candidate = base;
    let i = 1;
    while (await this.prisma.workspace.findUnique({ where: { slug: candidate } })) {
      i += 1;
      candidate = `${base}-${i}`;
      if (i > 50) {
        throw new Error("Could not allocate a unique slug");
      }
    }
    return candidate;
  }
}
