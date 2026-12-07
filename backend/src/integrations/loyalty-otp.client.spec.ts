import { ZernioClient } from "./zernio.client";

describe("ZernioClient.sendOtpTemplate (loyalty OTP)", () => {
  let client: ZernioClient;
  let fetchMock: jest.Mock;
  const reply = (body: unknown) =>
    fetchMock.mockResolvedValueOnce({ ok: true, status: 201, text: () => Promise.resolve(JSON.stringify(body)) });
  const call = (i = 0) => {
    const [url, init] = fetchMock.mock.calls[i];
    return {
      url: String(url),
      method: init.method,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(init.body as string),
      signal: init.signal as AbortSignal,
    };
  };
  const input = {
    accountId: "acc1",
    phoneDigits: "962790000001",
    templateName: "kewy_otp",
    templateLanguage: "ar",
    code: "731942",
    buttonSubType: "url" as const,
    idempotencyKey: "loyalty-otp-ws1-chal_0001",
    timeoutMs: 8000,
  };

  beforeEach(() => {
    process.env.ZERNIO_API_KEY = "test-key";
    delete process.env.ZERNIO_BASE_URL;
    client = new ZernioClient();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it("posts the template to the phone as participantId, the code in the body and the OTP button", async () => {
    reply({ messageId: "zm1", conversationId: "zc1", participantId: "962790000001" });
    const res = await client.sendOtpTemplate(input);
    const c = call();
    expect(c.url).toBe("https://zernio.com/api/v1/inbox/conversations");
    expect(c.method).toBe("POST");
    expect(c.headers["Idempotency-Key"]).toBe("loyalty-otp-ws1-chal_0001");
    expect(c.body).toEqual({
      accountId: "acc1",
      participantId: "962790000001",
      templateName: "kewy_otp",
      templateLanguage: "ar",
      templateParams: ["731942"],
      templateButtonParams: [{ index: 0, subType: "url", value: "731942" }],
    });
    expect(c.signal).toBeInstanceOf(AbortSignal);
    expect(res).toEqual({ messageId: "zm1" });
  });

  it("sends the body alone when the template has no button, and reads the other answer shapes", async () => {
    reply({ data: { messageId: "zm2" } });
    expect(await client.sendOtpTemplate({ ...input, buttonSubType: null })).toEqual({ messageId: "zm2" });
    expect(call().body).not.toHaveProperty("templateButtonParams");
    reply({ message: { _id: "zm3" } });
    expect(await client.sendOtpTemplate({ ...input, buttonSubType: "copy_code" })).toEqual({ messageId: "zm3" });
    expect(call(1).body.templateButtonParams).toEqual([{ index: 0, subType: "copy_code", value: "731942" }]);
  });
});
