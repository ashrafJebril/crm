import "reflect-metadata";
import { ForbiddenException, HttpException, Logger } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { makeFakePrisma } from "../channels/test-prisma";
import { SamemhaOrderService } from "./samemha-order.service";
import { SamemhaConfirmDto, SamemhaOrderDto } from "./samemha-order.dto";
import {
  parsePhones,
  samemhaConfirmConfig,
  samemhaOrderConfig,
  samemhaReplyAction,
  templateParam,
} from "./samemha-order.config";

const ENV_KEYS = [
  "SAMEMHA_ORDER_SECRET",
  "SAMEMHA_ORDER_PHONES",
  "SAMEMHA_ORDER_WORKSPACE_ID",
  "SAMEMHA_ORDER_TEMPLATE",
  "SAMEMHA_ORDER_LANG",
  "SAMEMHA_CONFIRM_TEMPLATE",
  "SAMEMHA_CONFIRM_LANG",
  "SAMEMHA_REPLY_TEMPLATE",
  "SAMEMHA_REPLY_LANG",
  "SAMEMHA_SHOP_REPLY_URL",
  "LOYALTY_OTP_WORKSPACE_ID",
];
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  jest.restoreAllMocks();
});

const zernioChannel = {
  id: "ch-wa",
  workspaceId: "ws1",
  kind: "whatsapp",
  provider: "zernio",
  externalId: "acc1",
  status: "active",
  isDefault: true,
  integrationId: null,
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
};

const ORDER: SamemhaOrderDto = {
  orderNumber: "WYA-1042",
  customerName: "Ahmad\nSaleh",
  summary: "2 items ·    35.00 JOD",
  link: "https://admin.samemha.com/orders/abc",
};

function build(seed: Parameters<typeof makeFakePrisma>[0] = { channel: [zernioChannel] }) {
  const prisma = makeFakePrisma(seed);
  const zernio = { sendTemplateToPhone: jest.fn(async () => ({ messageId: "zm1", conversationId: "c1" })) };
  const svc = new SamemhaOrderService(prisma, zernio as never);
  return { zernio, svc };
}

function configure() {
  process.env.SAMEMHA_ORDER_WORKSPACE_ID = "ws1";
  process.env.SAMEMHA_ORDER_PHONES = "+962790000001, +962 79 000 0002";
}

describe("samemhaOrderConfig", () => {
  it("is null until a workspace and a phone are set", () => {
    expect(samemhaOrderConfig({})).toBeNull();
    expect(samemhaOrderConfig({ SAMEMHA_ORDER_WORKSPACE_ID: "ws1" })).toBeNull();
    expect(samemhaOrderConfig({ SAMEMHA_ORDER_PHONES: "+962790000001" })).toBeNull();
  });

  it("falls back to the loyalty workspace and applies defaults", () => {
    expect(samemhaOrderConfig({ LOYALTY_OTP_WORKSPACE_ID: "kewy", SAMEMHA_ORDER_PHONES: "+962790000001" })).toEqual({
      workspaceId: "kewy",
      phones: ["+962790000001"],
      templateName: "samemha_new_order",
      language: "ar",
    });
  });

  it("parses phones: strips spaces and dashes, drops bad entries and duplicates", () => {
    expect(parsePhones("+962 79-000-0001, 0790000002, ,+962790000001,+962790000003")).toEqual([
      "+962790000001",
      "+962790000003",
    ]);
  });

  it("flattens template params the way Meta accepts them", () => {
    expect(templateParam("a\nb\t c     d", 50)).toBe("a b c d");
    expect(templateParam("   ", 50)).toBe("-");
    expect(templateParam("abcdef", 4)).toBe("abc…");
  });
});

describe("SamemhaOrderService.verifySecret", () => {
  it("refuses when unset or wrong, accepts the right one", () => {
    const { svc } = build();
    expect(() => svc.verifySecret("x")).toThrow(ForbiddenException);
    process.env.SAMEMHA_ORDER_SECRET = "s3cret-value";
    expect(() => svc.verifySecret(undefined)).toThrow(ForbiddenException);
    expect(() => svc.verifySecret("wrong-value!")).toThrow(ForbiddenException);
    expect(() => svc.verifySecret("s3cret-value")).not.toThrow();
  });
});

describe("SamemhaOrderService.notify", () => {
  it("sends the template to every configured phone with flattened params", async () => {
    configure();
    const { svc, zernio } = build();
    const res = await svc.notify(ORDER);

    expect(res.ok).toBe(true);
    expect(res.results).toEqual([
      { phone: "+9627…0001", ok: true, messageId: "zm1" },
      { phone: "+9627…0002", ok: true, messageId: "zm1" },
    ]);
    expect(zernio.sendTemplateToPhone).toHaveBeenCalledTimes(2);
    expect(zernio.sendTemplateToPhone).toHaveBeenCalledWith({
      accountId: "acc1",
      phone: "+962790000001",
      templateName: "samemha_new_order",
      templateLanguage: "ar",
      templateParams: ["WYA-1042", "Ahmad Saleh", "2 items · 35.00 JOD", "https://admin.samemha.com/orders/abc"],
      idempotencyKey: "samemha-order-ws1-WYA-1042-962790000001",
    });
  });

  it("503 when not configured", async () => {
    const { svc } = build();
    await expect(svc.notify(ORDER)).rejects.toMatchObject({ response: { message: "samemha_order.not_configured" } });
  });

  it("409 when the workspace has no connected WhatsApp number", async () => {
    configure();
    const { svc } = build({ channel: [] });
    await expect(svc.notify(ORDER)).rejects.toMatchObject({ response: { message: "samemha_order.not_connected" } });
  });

  it("one failing phone does not block the other", async () => {
    configure();
    const { svc, zernio } = build();
    zernio.sendTemplateToPhone
      .mockRejectedValueOnce(new Error("template not approved"))
      .mockResolvedValueOnce({ messageId: "zm2", conversationId: "c2" });
    const res = await svc.notify(ORDER);
    expect(res.results).toEqual([
      { phone: "+9627…0001", ok: false, error: "template not approved" },
      { phone: "+9627…0002", ok: true, messageId: "zm2" },
    ]);
  });

  it("502 when no phone got it", async () => {
    configure();
    const { svc, zernio } = build();
    zernio.sendTemplateToPhone.mockRejectedValue(new Error("down"));
    const err = await svc.notify(ORDER).catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(502);
    expect(err.getResponse()).toMatchObject({ message: "samemha_order.failed" });
  });
});

describe("SamemhaOrderDto", () => {
  it("accepts a real order and rejects bad fields", async () => {
    expect(await validate(plainToInstance(SamemhaOrderDto, ORDER))).toHaveLength(0);
    const bad = await validate(
      plainToInstance(SamemhaOrderDto, { orderNumber: "a b", customerName: "", summary: "x", link: "javascript:alert(1)" }),
    );
    expect(bad.map((e) => e.property).sort()).toEqual(["customerName", "link", "orderNumber"]);
  });
});

// ─── Order confirmation ───────────────────────────────────────────────────

const CONFIRM: SamemhaConfirmDto = {
  orderNumber: "WYA-1042",
  phone: "+962796261184",
  customerName: "أحمد",
  items: "👕 تيشيرت – أسود – M – الكمية 1",
  subtotal: "9 د.أ",
  shipping: "2 د.أ",
  total: "11 د.أ",
  address: "عمّان – خلدا",
};

function configureReplies() {
  configure();
  process.env.SAMEMHA_ORDER_SECRET = "s3cret";
  process.env.SAMEMHA_SHOP_REPLY_URL = "https://shop.example/webhooks/crm/order-reply";
}

const REPLY = {
  workspaceId: "ws1",
  channel: "whatsapp",
  phone: "+962796261184",
  text: "تأكيد الطلب",
  messageId: "wamid.1",
};

function shopAnswers(body: unknown, status = 200) {
  return jest
    .spyOn(global, "fetch")
    .mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

describe("samemhaReplyAction", () => {
  it.each([
    ["تأكيد الطلب", "confirm"],
    ["  تاكيد  ", "confirm"],
    ["تأكيد الطلب ✅", "confirm"],
    ["أكد الطلب!", "confirm"],
    ["Confirm order", "confirm"],
    ["تعديل الطلب", "change"],
    ["تعديل", "change"],
  ])("%s → %s", (text, action) => {
    expect(samemhaReplyAction(text)).toBe(action);
  });

  it.each([["اكيد"], ["بدي أتأكد من المقاس قبل التأكيد"], ["مرحبا"], [""]])("ignores %p", (text) => {
    expect(samemhaReplyAction(text)).toBeNull();
  });
});

describe("samemhaConfirmConfig", () => {
  it("needs only a workspace, and defaults to the approved en templates", () => {
    expect(samemhaConfirmConfig({})).toBeNull();
    expect(samemhaConfirmConfig({ LOYALTY_OTP_WORKSPACE_ID: "ws9" })).toMatchObject({
      workspaceId: "ws9",
      confirmTemplate: "samemha_order_confirm",
      confirmLanguage: "en",
      replyTemplate: "samemha_order_reply",
      replyLanguage: "en",
      shopReplyUrl: null,
      staffPhones: [],
    });
  });
});

describe("SamemhaOrderService.requestConfirmation", () => {
  it("sends the confirmation template to the customer, once per order", async () => {
    process.env.SAMEMHA_ORDER_WORKSPACE_ID = "ws1";
    const { svc, zernio } = build();
    await expect(svc.requestConfirmation(CONFIRM)).resolves.toEqual({ ok: true, messageId: "zm1" });
    expect(zernio.sendTemplateToPhone).toHaveBeenCalledWith({
      accountId: "acc1",
      phone: "+962796261184",
      templateName: "samemha_order_confirm",
      templateLanguage: "en",
      templateParams: ["أحمد", "WYA-1042", CONFIRM.items, "9 د.أ", "2 د.أ", "11 د.أ", "عمّان – خلدا"],
      idempotencyKey: "samemha-confirm-ws1-WYA-1042",
    });
  });

  it("is 503 without a workspace and 409 without a WhatsApp number", async () => {
    await expect(build().svc.requestConfirmation(CONFIRM)).rejects.toMatchObject({ status: 503 });
    process.env.SAMEMHA_ORDER_WORKSPACE_ID = "ws1";
    await expect(build({ channel: [] }).svc.requestConfirmation(CONFIRM)).rejects.toMatchObject({ status: 409 });
  });

  it("is 502 when Zernio refuses", async () => {
    process.env.SAMEMHA_ORDER_WORKSPACE_ID = "ws1";
    const { svc, zernio } = build();
    zernio.sendTemplateToPhone.mockRejectedValueOnce(new Error("template paused"));
    await expect(svc.requestConfirmation(CONFIRM)).rejects.toMatchObject({ status: 502 });
  });

  it("validates the phone as E.164", async () => {
    const errors = await validate(plainToInstance(SamemhaConfirmDto, { ...CONFIRM, phone: "0796261184" }));
    expect(errors.map((e) => e.property)).toEqual(["phone"]);
  });
});

describe("SamemhaOrderService.onCustomerReply", () => {
  const matched = {
    matched: true,
    orderNumber: "WYA-1042",
    customerName: "أحمد صالح",
    link: "https://admin.samemha.com/orders/abc",
    already: false,
  };

  it("asks the shop, alerts each staff phone and thanks the customer", async () => {
    configureReplies();
    const fetchMock = shopAnswers(matched);
    const { svc, zernio } = build();

    const result = await svc.onCustomerReply(REPLY);

    expect(result?.action).toBe("confirm");
    expect(result?.reply).toContain("تم تأكيد طلبك رقم WYA-1042");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://shop.example/webhooks/crm/order-reply");
    expect((init!.headers as Record<string, string>)["x-samemha-secret"]).toBe("s3cret");
    expect(JSON.parse(init!.body as string)).toEqual({ phone: "+962796261184", action: "confirm" });

    expect(zernio.sendTemplateToPhone).toHaveBeenCalledTimes(2);
    expect(zernio.sendTemplateToPhone).toHaveBeenCalledWith(
      expect.objectContaining({
        phone: "+962790000001",
        templateName: "samemha_order_reply",
        templateLanguage: "en",
        templateParams: ["WYA-1042", "أحمد صالح", "أكد الطلب ✅", "https://admin.samemha.com/orders/abc"],
        idempotencyKey: "samemha-reply-ws1-WYA-1042-wamid.1-962790000001",
      }),
    );
  });

  it("tells the customer but does not alert the staff again for an answer already given", async () => {
    configureReplies();
    shopAnswers({ ...matched, already: true });
    const { svc, zernio } = build();
    const result = await svc.onCustomerReply(REPLY);
    expect(result?.reply).toContain("مؤكد");
    expect(zernio.sendTemplateToPhone).not.toHaveBeenCalled();
  });

  it("passes a change request on as such", async () => {
    configureReplies();
    const fetchMock = shopAnswers(matched);
    const { svc, zernio } = build();
    const result = await svc.onCustomerReply({ ...REPLY, text: "تعديل الطلب" });
    expect(result?.action).toBe("change");
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string).action).toBe("change");
    expect(zernio.sendTemplateToPhone).toHaveBeenCalledWith(
      expect.objectContaining({ templateParams: expect.arrayContaining(["طلب تعديل ✏️"]) }),
    );
  });

  it("leaves the message alone when the shop has no order waiting", async () => {
    configureReplies();
    shopAnswers({ matched: false });
    const { svc, zernio } = build();
    await expect(svc.onCustomerReply(REPLY)).resolves.toBeNull();
    expect(zernio.sendTemplateToPhone).not.toHaveBeenCalled();
  });

  it("leaves it alone, without throwing, when the shop fails", async () => {
    configureReplies();
    jest.spyOn(global, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));
    await expect(build().svc.onCustomerReply(REPLY)).resolves.toBeNull();
    shopAnswers({}, 500);
    await expect(build().svc.onCustomerReply(REPLY)).resolves.toBeNull();
  });

  it("never asks the shop about other messages, workspaces, channels, or when unset", async () => {
    const fetchMock = jest.spyOn(global, "fetch");
    const { svc } = build();
    await expect(svc.onCustomerReply(REPLY)).resolves.toBeNull(); // not configured
    configureReplies();
    await expect(svc.onCustomerReply({ ...REPLY, text: "مرحبا" })).resolves.toBeNull();
    await expect(svc.onCustomerReply({ ...REPLY, workspaceId: "other" })).resolves.toBeNull();
    await expect(svc.onCustomerReply({ ...REPLY, channel: "instagram" })).resolves.toBeNull();
    await expect(svc.onCustomerReply({ ...REPLY, phone: null })).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
