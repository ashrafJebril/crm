import { BadRequestException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma, type Order } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { ConversationEventsService, type EventActor } from "../conversation-events/conversation-events.service";
import type { OrdersServiceContract } from "../parity/parity-contracts";
import { emitTrigger } from "../parity/parity-triggers";
import { CapiService } from "./capi.service";

export const ORDER_STATUSES = ["pending", "paid", "cancelled", "refunded"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
const CURRENCY = /^[A-Z]{3}$/;
const DAY_MS = 86_400_000;
const MAX_VALUE = 999_999_999;

const bad = (message: string) => new BadRequestException({ statusCode: 400, message });
const notFound = (message: string) => new NotFoundException({ statusCode: 404, message });
const toNum = (v: unknown) => Number(String(v));

export interface CreateOrderInput {
  contactId: string;
  conversationId?: string | null;
  value: number;
  currency?: string | null;
  note?: string | null;
  items?: unknown;
  status?: OrderStatus;
}

export interface OrderListQuery {
  from?: string;
  to?: string;
  contactId?: string;
  adSourceId?: string;
  status?: string;
  page?: string | number;
  pageSize?: string | number;
}

/** A day (`YYYY-MM-DD`, UTC) or an ISO instant; `end` makes a bare day inclusive. */
function parseBound(v: string | undefined, end: boolean): Date | undefined {
  if (!v) return undefined;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(v);
  const t = Date.parse(day ? `${v}T00:00:00.000Z` : v);
  if (!Number.isFinite(t)) throw bad("orders.range_invalid");
  return new Date(day && end ? t + DAY_MS : t);
}

/**
 * respond.io parity — orders, the revenue source of truth (never a
 * conversation state). `create` freezes the attributed ad touch:
 *   1. the latest AdReferral of the given conversation;
 *   2. else the contact's last touch (`lastAdReferralId`) when it is within
 *      the workspace's attribution window (CapiSettings.attributionWindowDays,
 *      default 7) before now;
 *   3. else none (direct / organic).
 * Then records `order_created` on the timeline, emits the `order_created`
 * workflow trigger and, when the settings say so, queues one CAPI Purchase
 * with event_id = order.publicId. A status change never re-sends CAPI.
 */
@Injectable()
export class OrdersService implements OrdersServiceContract {
  constructor(
    private readonly prisma: PrismaService,
    private readonly capi: CapiService,
    @Optional() private readonly events?: ConversationEventsService,
    @Optional() private readonly emitter?: EventEmitter2,
  ) {}

  /** The attributed AdReferral id for an order created now (see class doc). */
  async resolveAttribution(
    workspaceId: string,
    contact: { id: string; lastAdReferralId: string | null },
    conversationId: string | null,
    windowDays: number,
    now: Date = new Date(),
  ): Promise<string | null> {
    if (conversationId) {
      const touch = await this.prisma.adReferral.findFirst({
        where: { workspaceId, conversationId },
        orderBy: [{ referredAt: "desc" }, { id: "desc" }],
        select: { id: true },
      });
      if (touch) return touch.id;
    }
    if (!contact.lastAdReferralId) return null;
    const last = await this.prisma.adReferral.findFirst({
      where: { id: contact.lastAdReferralId, workspaceId },
      select: { id: true, referredAt: true },
    });
    if (!last) return null;
    const age = now.getTime() - last.referredAt.getTime();
    return age >= 0 && age <= windowDays * DAY_MS ? last.id : null;
  }

  async create(
    workspaceId: string,
    input: CreateOrderInput,
    actor: EventActor,
    now: Date = new Date(),
  ): Promise<ReturnType<typeof shapeOrder> & { capiStatus: string | null }> {
    const body = (input ?? {}) as unknown as Record<string, unknown>;
    const contactId = typeof body.contactId === "string" ? body.contactId : "";
    if (!contactId) throw bad("orders.contact_required");
    const value = Number(body.value);
    if (!Number.isFinite(value) || value <= 0 || value > MAX_VALUE) throw bad("orders.value_invalid");
    const status = (body.status ?? "paid") as OrderStatus;
    if (!(ORDER_STATUSES as readonly string[]).includes(status)) throw bad("orders.status_invalid");
    const note = body.note == null || body.note === "" ? null : String(body.note).slice(0, 2000);

    const contact = await this.prisma.contact.findFirst({
      where: { id: contactId, workspaceId },
      select: { id: true, name: true, phone: true, email: true, lifecycle: true, lastAdReferralId: true },
    });
    if (!contact) throw notFound("orders.contact_not_found");
    const conversationId = typeof body.conversationId === "string" && body.conversationId ? body.conversationId : null;
    let conversation: { id: string; channel: string; channelId: string | null } | null = null;
    if (conversationId) {
      conversation = await this.prisma.conversation.findFirst({
        where: { id: conversationId, workspaceId, contactId: contact.id },
        select: { id: true, channel: true, channelId: true },
      });
      if (!conversation) throw notFound("orders.conversation_not_found");
    }

    const settings = await this.capi.getSettings(workspaceId);
    const currency = String(body.currency ?? settings?.defaultCurrency ?? "JOD").trim().toUpperCase();
    if (!CURRENCY.test(currency)) throw bad("orders.currency_invalid");
    const windowDays = settings?.attributionWindowDays ?? 7;
    const adReferralId = await this.resolveAttribution(workspaceId, contact, conversationId, windowDays, now);

    const order = await this.prisma.order.create({
      data: {
        workspaceId,
        contactId: contact.id,
        conversationId,
        adReferralId,
        attributionModel: "last_touch",
        value: new Prisma.Decimal(value.toFixed(3)),
        currency,
        status,
        items: body.items === undefined || body.items === null ? Prisma.DbNull : (body.items as Prisma.InputJsonValue),
        note,
        createdByType: actor.type === "contact" || actor.type === "system" ? "api" : actor.type,
        createdById: actor.id ?? null,
      },
    });
    const ad = await this.adOf(workspaceId, adReferralId);

    // The timeline event goes on the order's conversation, else the contact's latest.
    const timelineConv =
      conversation ??
      (await this.prisma.conversation.findFirst({
        where: { workspaceId, contactId: contact.id },
        orderBy: { updatedAt: "desc" },
        select: { id: true, channel: true, channelId: true },
      }));
    if (timelineConv && this.events) {
      await this.events.record({
        workspaceId,
        conversationId: timelineConv.id,
        contactId: contact.id,
        type: "order_created",
        actor,
        data: { orderId: order.id, value, currency, adName: ad?.adName ?? ad?.headline ?? null, status },
      });
    }

    emitTrigger(this.emitter, workspaceId, "order_created", {
      contact: { id: contact.id, name: contact.name, phone: contact.phone, email: contact.email, lifecycle: contact.lifecycle },
      order: { id: order.id, publicId: order.publicId, value, currency, status },
      conversation: conversation ? { id: conversation.id, channel: conversation.channel, channelId: conversation.channelId } : null,
    });

    let capiStatus: string | null = null;
    if (settings?.purchaseOnOrder && status === "paid") {
      const row = await this.capi.enqueueRow(
        workspaceId,
        { eventName: "Purchase", contactId: contact.id, conversationId, orderId: order.id, value, currency, eventId: order.publicId },
        now,
      );
      capiStatus = row?.status ?? null;
    }
    return { ...shapeOrder(order, ad, contact.name), capiStatus };
  }

  async list(workspaceId: string, q: OrderListQuery = {}) {
    const page = Math.max(1, Math.floor(Number(q.page) || 1));
    const pageSize = Math.min(200, Math.max(1, Math.floor(Number(q.pageSize) || 50)));
    const gte = parseBound(q.from, false);
    const lt = parseBound(q.to, true);
    if (q.status && !(ORDER_STATUSES as readonly string[]).includes(q.status)) throw bad("orders.status_invalid");
    let referralIds: string[] | undefined;
    if (q.adSourceId) {
      const refs = await this.prisma.adReferral.findMany({
        where: { workspaceId, adSourceId: q.adSourceId },
        select: { id: true },
      });
      referralIds = refs.map((r) => r.id);
    }
    const where: Prisma.OrderWhereInput = {
      workspaceId,
      ...(q.contactId ? { contactId: q.contactId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(gte || lt ? { createdAt: { ...(gte ? { gte } : {}), ...(lt ? { lt } : {}) } } : {}),
      ...(referralIds ? { adReferralId: { in: referralIds } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.order.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.order.count({ where }),
    ]);
    const ads = await this.adsOf(workspaceId, rows.map((r) => r.adReferralId));
    const contactIds = [...new Set(rows.map((r) => r.contactId))];
    const contacts = contactIds.length
      ? await this.prisma.contact.findMany({ where: { workspaceId, id: { in: contactIds } }, select: { id: true, name: true } })
      : [];
    const names = new Map(contacts.map((c) => [c.id, c.name]));
    return {
      items: rows.map((r) => shapeOrder(r, r.adReferralId ? (ads.get(r.adReferralId) ?? null) : null, names.get(r.contactId) ?? null)),
      total,
      page,
      pageSize,
    };
  }

  /** Change the status (and/or note). Never touches the CAPI outbox. */
  async update(workspaceId: string, id: string, body: { status?: string; note?: string | null }) {
    const b = (body ?? {}) as Record<string, unknown>;
    const order = await this.prisma.order.findFirst({ where: { id, workspaceId } });
    if (!order) throw notFound("orders.not_found");
    const data: Prisma.OrderUpdateInput = {};
    if (b.status !== undefined) {
      if (!(ORDER_STATUSES as readonly string[]).includes(String(b.status))) throw bad("orders.status_invalid");
      data.status = String(b.status);
    }
    if (b.note !== undefined) data.note = b.note === null || b.note === "" ? null : String(b.note).slice(0, 2000);
    const row = Object.keys(data).length ? await this.prisma.order.update({ where: { id: order.id }, data }) : order;
    const ad = await this.adOf(workspaceId, row.adReferralId);
    return shapeOrder(row, ad, null);
  }

  /** Alias used by the contract docs: status change only. */
  updateStatus(workspaceId: string, id: string, status: OrderStatus) {
    return this.update(workspaceId, id, { status });
  }

  async listForContact(workspaceId: string, contactId: string) {
    const contact = await this.prisma.contact.findFirst({ where: { id: contactId, workspaceId }, select: { id: true } });
    if (!contact) throw notFound("orders.contact_not_found");
    const res = await this.list(workspaceId, { contactId, pageSize: 200 });
    const totals = new Map<string, number>();
    for (const o of res.items) if (o.status === "paid") totals.set(o.currency, (totals.get(o.currency) ?? 0) + o.value);
    return {
      items: res.items,
      total: res.total,
      paidTotals: [...totals.entries()].map(([currency, amount]) => ({ currency, amount: Math.round(amount * 1000) / 1000 })),
    };
  }

  private async adOf(workspaceId: string, adReferralId: string | null): Promise<OrderAd | null> {
    if (!adReferralId) return null;
    return (await this.adsOf(workspaceId, [adReferralId])).get(adReferralId) ?? null;
  }

  private async adsOf(workspaceId: string, ids: Array<string | null>): Promise<Map<string, OrderAd>> {
    const want = [...new Set(ids.filter((x): x is string => !!x))];
    const out = new Map<string, OrderAd>();
    if (!want.length) return out;
    const refs = await this.prisma.adReferral.findMany({
      where: { workspaceId, id: { in: want } },
      select: { id: true, adSourceId: true, referredAt: true, ctwaClid: true },
    });
    const srcIds = [...new Set(refs.map((r) => r.adSourceId))];
    const sources = srcIds.length
      ? await this.prisma.adSource.findMany({
          where: { workspaceId, id: { in: srcIds } },
          select: { id: true, sourceId: true, adName: true, adSetName: true, campaignName: true, headline: true },
        })
      : [];
    const byId = new Map(sources.map((s) => [s.id, s]));
    for (const r of refs) {
      const s = byId.get(r.adSourceId);
      out.set(r.id, {
        adReferralId: r.id,
        adSourceId: r.adSourceId,
        adId: s?.sourceId ?? null,
        adName: s?.adName ?? null,
        adSetName: s?.adSetName ?? null,
        campaignName: s?.campaignName ?? null,
        headline: s?.headline ?? null,
        referredAt: r.referredAt.toISOString(),
      });
    }
    return out;
  }
}

export interface OrderAd {
  adReferralId: string;
  adSourceId: string;
  adId: string | null;
  adName: string | null;
  adSetName: string | null;
  campaignName: string | null;
  headline: string | null;
  referredAt: string;
}

export function shapeOrder(o: Order, ad: OrderAd | null, contactName: string | null) {
  return {
    id: o.id,
    publicId: o.publicId,
    contactId: o.contactId,
    contactName,
    conversationId: o.conversationId,
    adReferralId: o.adReferralId,
    attributionModel: o.attributionModel,
    ad,
    value: toNum(o.value),
    currency: o.currency,
    status: o.status,
    items: o.items ?? null,
    note: o.note,
    createdByType: o.createdByType,
    createdById: o.createdById,
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
  };
}
