import { makeFakePrisma } from "../channels/test-prisma";
import { LoyaltyOtpLedger } from "./loyalty-otp-ledger";
import { hashPhone, LOYALTY_OTP_MATCH_WINDOW_MS, LOYALTY_OTP_RETENTION_MS } from "./loyalty-otp-config";
import { ZernioService } from "./zernio.service";

const PHONE_DIGITS = "962790000001";

function row(over: Record<string, unknown> = {}) {
  return {
    id: "od1",
    workspaceId: "ws1",
    requestId: "chal_0001",
    accountId: "acc1",
    phoneHash: hashPhone(PHONE_DIGITS),
    templateName: "kewy_otp",
    providerMessageId: null,
    status: "sending",
    failureCode: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

const status = (type: string, over: Record<string, unknown> = {}) => ({
  event: type,
  message: { id: "zm1", platformMessageId: "wamid.1", direction: "outgoing", ...over },
  conversation: { id: "zc1", participantId: PHONE_DIGITS },
  account: { accountId: "acc1", platform: "whatsapp" },
});

function build(rows: Array<Record<string, unknown>>) {
  const prisma = makeFakePrisma({ otpDispatch: rows });
  return { prisma, ledger: new LoyaltyOtpLedger(prisma) };
}

describe("LoyaltyOtpLedger.absorb", () => {
  it("takes a status for a known message id and only ever moves forward", async () => {
    const { prisma, ledger } = build([row({ providerMessageId: "zm1", status: "sent" })]);
    expect(await ledger.absorb("message.delivered", status("message.delivered") as never)).toBe(true);
    expect(prisma.db.otpDispatch[0].status).toBe("delivered");
    // Meta can report failed after a delivery: the delivery stands.
    expect(await ledger.absorb("message.failed", status("message.failed") as never)).toBe(true);
    expect(prisma.db.otpDispatch[0].status).toBe("delivered");
    expect(await ledger.absorb("message.read", status("message.read") as never)).toBe(true);
    expect(prisma.db.otpDispatch[0].status).toBe("read");
  });

  it("matches Meta's id too, and marks a failure", async () => {
    const { prisma, ledger } = build([row({ providerMessageId: "wamid.1", status: "sent" })]);
    expect(await ledger.absorb("message.failed", status("message.failed", { id: "other" }) as never)).toBe(true);
    expect(prisma.db.otpDispatch[0]).toMatchObject({ status: "failed", failureCode: "delivery_failed" });
  });

  it("ignores the same id on another Zernio account", async () => {
    const { ledger } = build([row({ providerMessageId: "zm1", accountId: "acc-other", status: "sent" })]);
    expect(await ledger.absorb("message.delivered", status("message.delivered") as never)).toBe(false);
  });

  it("claims the webhook that beats the send's answer, by phone and template", async () => {
    const { prisma, ledger } = build([row()]);
    const evt = status("message.sent");
    (evt.message as Record<string, unknown>).metadata = { templateName: "kewy_otp" };
    expect(await ledger.absorb("message.sent", evt as never)).toBe(true);
    expect(prisma.db.otpDispatch[0]).toMatchObject({ providerMessageId: "zm1", status: "sent" });
    // The answer arriving afterwards leaves the webhook's id and status alone.
    await ledger.sent("od1", "zm1-from-answer");
    expect(prisma.db.otpDispatch[0]).toMatchObject({ providerMessageId: "zm1", status: "sent" });
  });

  it("does not claim another template, an inbound message, an old row or a refused one", async () => {
    const other = status("message.sent");
    (other.message as Record<string, unknown>).metadata = { templateName: "eid_offer" };
    expect(await build([row()]).ledger.absorb("message.sent", other as never)).toBe(false);

    const inbound = status("message.sent", { direction: "incoming" });
    expect(await build([row()]).ledger.absorb("message.sent", inbound as never)).toBe(false);

    const old = row({ createdAt: new Date(Date.now() - LOYALTY_OTP_MATCH_WINDOW_MS - 1_000) });
    expect(await build([old]).ledger.absorb("message.sent", status("message.sent") as never)).toBe(false);

    expect(await build([row({ status: "rejected" })]).ledger.absorb("message.sent", status("message.sent") as never)).toBe(false);
  });

  it("is false for events that are not statuses or carry no id or account", async () => {
    const { ledger } = build([row({ providerMessageId: "zm1", status: "sent" })]);
    expect(await ledger.absorb("message.received", status("message.received") as never)).toBe(false);
    expect(await ledger.absorb("message.sent", { event: "message.sent", account: { accountId: "acc1" } } as never)).toBe(false);
    expect(await ledger.absorb("message.sent", { event: "message.sent", message: { id: "zm1" } } as never)).toBe(false);
  });

  it("never throws: a database error leaves the event to its usual path", async () => {
    const { prisma, ledger } = build([]);
    prisma.otpDispatch.findFirst.mockImplementationOnce(() => Promise.reject(new Error("db down")));
    await expect(ledger.absorb("message.sent", status("message.sent") as never)).resolves.toBe(false);
  });
});

describe("LoyaltyOtpLedger.begin", () => {
  const input = { workspaceId: "ws1", requestId: "chal_0001", accountId: "acc1", phone: "+962790000001", templateName: "kewy_otp" };

  it("opens a row, and a finished one is done", async () => {
    const { prisma, ledger } = build([]);
    const first = await ledger.begin(input);
    expect(first.kind).toBe("send");
    await ledger.sent((first as { id: string }).id, "zm1");
    expect(await ledger.begin(input)).toEqual({ kind: "done", messageId: "zm1" });
    expect(prisma.db.otpDispatch).toHaveLength(1);
  });

  it("a row that went out without an id is done too", async () => {
    const { ledger } = build([row({ status: "delivered" })]);
    expect(await ledger.begin(input)).toEqual({ kind: "done", messageId: null });
    expect(await ledger.finished("ws1", "chal_0001")).toEqual({ messageId: null });
  });

  it("reopens a refused row", async () => {
    const { prisma, ledger } = build([row({ status: "rejected", failureCode: "loyalty_otp.refused" })]);
    expect(await ledger.begin(input)).toEqual({ kind: "send", id: "od1" });
    expect(prisma.db.otpDispatch[0]).toMatchObject({ status: "sending", failureCode: null });
    expect(await ledger.finished("ws1", "chal_0001")).toBeNull();
  });

  it("two concurrent first attempts share one row (unique clash, then re-read)", async () => {
    const { prisma, ledger } = build([row()]);
    prisma.otpDispatch.findUnique.mockImplementationOnce(() => Promise.resolve(null));
    expect(await ledger.begin(input)).toEqual({ kind: "send", id: "od1" });
    expect(prisma.db.otpDispatch).toHaveLength(1);
  });
});

describe("LoyaltyOtpLedger.prune", () => {
  it("deletes rows past retention only", async () => {
    const now = Date.now();
    const { prisma, ledger } = build([
      row({ id: "old", requestId: "r-old", createdAt: new Date(now - LOYALTY_OTP_RETENTION_MS - 1) }),
      row({ id: "new", requestId: "r-new", createdAt: new Date(now - 1_000) }),
    ]);
    expect(await ledger.prune(now)).toBe(1);
    expect(prisma.db.otpDispatch.map((r: { id: string }) => r.id)).toEqual(["new"]);
  });
});

describe("ZernioService.handleEvent with loyalty codes", () => {
  const waChannel = {
    id: "ch-wa",
    workspaceId: "ws1",
    kind: "whatsapp",
    provider: "zernio",
    externalId: "acc1",
    displayName: "Kewy",
    status: "active",
    isDefault: true,
    integrationId: null,
    secretsEnc: null,
    createdAt: new Date("2026-01-01"),
    updatedAt: new Date("2026-01-01"),
  };

  function service(prisma: ReturnType<typeof makeFakePrisma>, ledger?: LoyaltyOtpLedger) {
    const args: unknown[] = [
      prisma,
      { emitToWorkspace: jest.fn() },
      {},
      {},
      { onInboundMessage: jest.fn(async () => {}), onOutboundReply: jest.fn(async () => {}) },
      { enabled: false },
      { isConfigured: () => false },
    ];
    // The ledger comes right before the last argument (the optional conversation-state
    // service, which stays unset); the optional ones before it stay unset.
    const all: unknown[] = Array(ZernioService.length).fill(undefined);
    all.splice(0, args.length, ...args);
    all[all.length - 2] = ledger;
    return new (ZernioService as unknown as new (...a: unknown[]) => ZernioService)(...all);
  }

  const sentEvent = (id: string) => ({
    event: "message.sent",
    message: {
      id,
      platform: "whatsapp",
      direction: "outgoing",
      text: "731942 is your verification code.",
      metadata: { templateName: "kewy_otp" },
    },
    conversation: { id: "zc1", participantId: PHONE_DIGITS },
    account: { accountId: "acc1", platform: "whatsapp" },
  });

  it("keeps a code's message.sent out of the inbox (no contact, conversation or message)", async () => {
    const prisma = makeFakePrisma({ channel: [waChannel], otpDispatch: [row({ providerMessageId: "zm1", status: "sent" })] });
    await service(prisma, new LoyaltyOtpLedger(prisma)).handleEvent(sentEvent("zm1") as never);
    expect(prisma.db.contact).toHaveLength(0);
    expect(prisma.db.conversation).toHaveLength(0);
    expect(prisma.db.message).toHaveLength(0);
  });

  it("also when the webhook arrives before the send's answer", async () => {
    const prisma = makeFakePrisma({ channel: [waChannel], otpDispatch: [row()] });
    await service(prisma, new LoyaltyOtpLedger(prisma)).handleEvent(sentEvent("zm1") as never);
    expect(prisma.db.message).toHaveLength(0);
    expect(prisma.db.otpDispatch[0]).toMatchObject({ providerMessageId: "zm1", status: "sent" });
  });

  it("an outbound message that is not a code still reaches the inbox", async () => {
    const prisma = makeFakePrisma({ channel: [waChannel], otpDispatch: [row({ providerMessageId: "zm1", status: "sent" })] });
    const evt = sentEvent("zm-other");
    evt.message.metadata = { templateName: "eid_offer" };
    evt.message.text = "Eid offer";
    await service(prisma, new LoyaltyOtpLedger(prisma)).handleEvent(evt as never);
    expect(prisma.db.message).toHaveLength(1);
    expect(prisma.db.message[0]).toMatchObject({ body: "Eid offer", from: "human" });
  });
});
