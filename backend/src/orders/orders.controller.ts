import { Body, Controller, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { CurrentUserId, CurrentWorkspace } from "../common/current-workspace.decorator";
import { OrdersService, type CreateOrderInput } from "./orders.service";

/** respond.io parity — orders (contacts.update to write, contacts.view to read). */
@Controller("orders")
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  /** `{contactId, conversationId?, value, currency?, note?, items?, status?}` → the order + `capiStatus`. */
  @Post()
  create(@CurrentWorkspace() workspaceId: string, @CurrentUserId() userId: string, @Body() body: CreateOrderInput) {
    return this.orders.create(workspaceId, body, { type: "user", id: userId });
  }

  /** `?from&to&contactId&adSourceId&status&page&pageSize` (from/to: YYYY-MM-DD inclusive or ISO). */
  @Get()
  list(
    @CurrentWorkspace() workspaceId: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
    @Query("contactId") contactId?: string,
    @Query("adSourceId") adSourceId?: string,
    @Query("status") status?: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
  ) {
    return this.orders.list(workspaceId, { from, to, contactId, adSourceId, status, page, pageSize });
  }

  /** `{status?: pending|paid|cancelled|refunded, note?}`. Never re-sends the CAPI Purchase. */
  @Patch(":id")
  update(@CurrentWorkspace() workspaceId: string, @Param("id") id: string, @Body() body: { status?: string; note?: string | null }) {
    return this.orders.update(workspaceId, id, body);
  }
}

/** A contact's orders (newest first) with paid totals per currency. */
@Controller("contacts")
export class ContactOrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get(":id/orders")
  list(@CurrentWorkspace() workspaceId: string, @Param("id") id: string) {
    return this.orders.listForContact(workspaceId, id);
  }
}
