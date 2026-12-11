import "reflect-metadata";
import { ForbiddenException, HttpException, Logger } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { makeFakePrisma } from "../channels/test-prisma";
import { SamemhaOrderService } from "./samemha-order.service";
import { SamemhaOrderDto } from "./samemha-order.dto";
import { parsePhones, samemhaOrderConfig, templateParam } from "./samemha-order.config";

const ENV_KEYS = [
  "SAMEMHA_ORDER_SECRET",
  "SAMEMHA_ORDER_PHONES",
  "SAMEMHA_ORDER_WORKSPACE_ID",
  "SAMEMHA_ORDER_TEMPLATE",
  "SAMEMHA_ORDER_LANG",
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
