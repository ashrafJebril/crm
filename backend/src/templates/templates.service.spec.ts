import { NotFoundException } from "@nestjs/common";
import { TemplatesService } from "./templates.service";
import { PrismaService } from "../prisma/prisma.service";
import { ZernioClient } from "../integrations/zernio.client";

/**
 * Templates must report META's verdict, not a local guess.
 *
 * The old controller stored `status: "approved"` on any row it could not submit
 * (and the demo seed did the same), so the Templates screen showed four
 * "approved" templates that Meta had never heard of — and every send failed.
 * Zernio proxies the WhatsApp Cloud API, so its list IS Meta's truth; these
 * tests pin the reconciliation to it.
 */
describe("TemplatesService.list — reconciliation against Meta", () => {
  const workspaceId = "ws1";

  const build = (opts: {
    local?: Array<Record<string, unknown>>;
    meta?: Array<Record<string, unknown>> | Error;
    accountId?: string | null;
  }) => {
    const local = opts.local ?? [];
    const prisma = {
      // SP-19: no mirrored channel yet, so the legacy Integration row is used.
      channel: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      integration: {
        findFirst: jest.fn().mockResolvedValue(
          opts.accountId === null ? null : { pageId: opts.accountId ?? "acc1", provider: "zernio" },
        ),
      },
      template: {
        findMany: jest.fn().mockResolvedValue(local),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve(data)),
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "new", ...data })),
      },
    };
    const client = {
      whatsappTemplates: jest.fn().mockImplementation(() =>
        opts.meta instanceof Error ? Promise.reject(opts.meta) : Promise.resolve(opts.meta ?? []),
      ),
    };
    const svc = new TemplatesService(
      prisma as unknown as PrismaService,
      client as unknown as ZernioClient,
    );
    return { svc, prisma, client };
  };

  it("reports Meta's verdict instead of the locally stored status", async () => {
    const { svc } = build({
      local: [{ id: "t1", name: "order_confirmed_v2", lang: "en", status: "approved", uses: 4812 }],
      meta: [
        {
          id: "meta-1",
          name: "order_confirmed_v2",
          language: "en",
          status: "REJECTED",
          category: "UTILITY",
        },
      ],
    });

    const rows = await svc.list(workspaceId);

    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("rejected");
  });

  it("marks a local row Meta has never seen as `local`, never approved", async () => {
    const { svc } = build({
      local: [{ id: "t1", name: "greetings", lang: "en", status: "approved", uses: 0 }],
      meta: [],
    });

    const rows = await svc.list(workspaceId);

    expect(rows[0].status).toBe("local");
    expect(rows[0].status).not.toBe("approved");
  });

  it("imports a template that exists at Meta but not locally", async () => {
    const { svc, prisma } = build({
      local: [],
      meta: [
        {
          id: "meta-9",
          name: "hello_world",
          language: "en_US",
          status: "APPROVED",
          category: "UTILITY",
          components: [{ type: "BODY", text: "Hello {{1}}" }],
        },
      ],
    });

    const rows = await svc.list(workspaceId);

    expect(prisma.template.create).toHaveBeenCalled();
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("hello_world");
    expect(rows[0].status).toBe("approved");
    // The EXACT Meta language must survive — sending "en" for an "en_US"
    // template is a template-not-found error at Meta.
    expect(rows[0].lang).toBe("en_US");
  });

  it("keeps the local uses counter when Meta confirms a template", async () => {
    const { svc } = build({
      local: [{ id: "t1", name: "appointment_24h", lang: "en", status: "approved", uses: 1304 }],
      meta: [
        {
          id: "meta-2",
          name: "appointment_24h",
          language: "en",
          status: "APPROVED",
          category: "UTILITY",
        },
      ],
    });

    const rows = await svc.list(workspaceId);

    expect(rows[0].uses).toBe(1304);
  });

  it("extracts body, footer and buttons out of Meta's components", async () => {
    const { svc } = build({
      local: [],
      meta: [
        {
          id: "meta-3",
          name: "order_update",
          language: "en",
          status: "APPROVED",
          category: "UTILITY",
          components: [
            { type: "HEADER", format: "TEXT", text: "Your order" },
            { type: "BODY", text: "Hi {{1}}, your order is ready." },
            { type: "FOOTER", text: "Reply STOP to opt out" },
            {
              type: "BUTTONS",
              buttons: [{ type: "QUICK_REPLY", text: "Thanks" }],
            },
          ],
        },
      ],
    });

    const rows = await svc.list(workspaceId);

    expect(rows[0].body).toBe("Hi {{1}}, your order is ready.");
    expect(rows[0].footer).toBe("Reply STOP to opt out");
    expect(rows[0].headerType).toBe("text");
    expect(rows[0].headerContent).toBe("Your order");
    expect(JSON.parse(rows[0].buttons as string)).toEqual([
      { type: "QUICK_REPLY", text: "Thanks" },
    ]);
  });

  it("still refuses to claim approved when Zernio is unreachable", async () => {
    // A Zernio outage must not resurrect the old fiction: an unverifiable row
    // reports `local`, so the screen never promises a send that cannot work.
    const { svc } = build({
      local: [
        { id: "t1", name: "greetings", lang: "en", status: "approved", uses: 0, metaTemplateId: null },
      ],
      meta: new Error("Zernio API unreachable"),
    });

    const rows = await svc.list(workspaceId);

    expect(rows[0].status).toBe("local");
  });

  it("trusts a previously confirmed row when Zernio is unreachable", async () => {
    const { svc } = build({
      local: [
        {
          id: "t1",
          name: "order_update",
          lang: "en",
          status: "approved",
          uses: 3,
          metaTemplateId: "meta-3",
        },
      ],
      meta: new Error("Zernio API unreachable"),
    });

    const rows = await svc.list(workspaceId);

    expect(rows[0].status).toBe("approved");
  });

  it("reports local rows as local when WhatsApp is not connected at all", async () => {
    const { svc, client } = build({
      accountId: null,
      local: [{ id: "t1", name: "greetings", lang: "en", status: "approved", uses: 0 }],
    });

    const rows = await svc.list(workspaceId);

    expect(client.whatsappTemplates).not.toHaveBeenCalled();
    expect(rows[0].status).toBe("local");
  });
});

describe("TemplatesService.create — real submission only", () => {
  const workspaceId = "ws1";

  const build = (accountId: string | null = "acc1") => {
    const prisma = {
      // SP-19: no mirrored channel yet, so the legacy Integration row is used.
      channel: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      integration: {
        findFirst: jest
          .fn()
          .mockResolvedValue(accountId === null ? null : { pageId: accountId, provider: "zernio" }),
      },
      template: {
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "t9", ...data })),
      },
    };
    const client = {
      createWhatsAppTemplate: jest.fn().mockResolvedValue({
        id: "meta-new",
        name: "order_ready",
        status: "PENDING",
        category: "UTILITY",
        language: "en",
      }),
    };
    const svc = new TemplatesService(
      prisma as unknown as PrismaService,
      client as unknown as ZernioClient,
    );
    return { svc, prisma, client };
  };

  it("submits a custom template and records Meta's pending verdict", async () => {
    const { svc, prisma, client } = build();

    const row = await svc.create(workspaceId, {
      name: "order_ready",
      lang: "en",
      category: "UTILITY",
      body: "Hi {{1}}, your order is ready.",
      footer: "Thanks",
    });

    expect(client.createWhatsAppTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: "acc1",
        name: "order_ready",
        category: "UTILITY",
        language: "en",
      }),
    );
    // Body/footer must reach Meta as real components, not just a local column.
    const sent = client.createWhatsAppTemplate.mock.calls[0][0];
    // Zernio validates the component discriminator as LOWERCASE — sending
    // Meta's uppercase "BODY" is rejected with "Invalid discriminator value.
    // Expected 'header' | 'body' | 'footer' | 'buttons' | ..." (hit live
    // 2026-08-28 creating a template from the UI).
    expect(sent.components).toEqual([
      {
        type: "body",
        text: "Hi {{1}}, your order is ready.",
        // Meta rejects a variable with no sample value — see the
        // "requires sample values" suite below.
        example: { body_text: [["sample1"]] },
      },
      { type: "footer", text: "Thanks" },
    ]);
    expect(row.status).toBe("pending");
    expect(prisma.template.create.mock.calls[0][0].data.metaTemplateId).toBe("meta-new");
    expect(prisma.template.create.mock.calls[0][0].data.submittedAt).toBeInstanceOf(Date);
  });

  it("creates from Meta's library as approved, with no review wait", async () => {
    const { svc, client } = build();
    client.createWhatsAppTemplate.mockResolvedValue({
      id: "meta-lib",
      name: "appointment_reminder",
      status: "APPROVED",
      category: "UTILITY",
      language: "en",
    });

    const row = await svc.create(workspaceId, {
      name: "appointment_reminder",
      lang: "en",
      category: "UTILITY",
      libraryTemplateName: "appointment_reminder",
    });

    expect(client.createWhatsAppTemplate).toHaveBeenCalledWith(
      expect.objectContaining({ libraryTemplateName: "appointment_reminder" }),
    );
    // Library templates carry no components of our own.
    expect(client.createWhatsAppTemplate.mock.calls[0][0].components).toBeUndefined();
    expect(row.status).toBe("approved");
  });

  it("refuses to invent an approved template when WhatsApp is not connected", async () => {
    const { svc, prisma } = build(null);

    // SP-13 ruling 6: the keyed 409 every marketing action shares.
    await expect(
      svc.create(workspaceId, {
        name: "order_ready",
        lang: "en",
        category: "UTILITY",
        body: "hi",
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: { statusCode: 409, message: "campaigns.whatsapp_not_connected", code: "WHATSAPP_NOT_CONNECTED" },
    });
    expect(prisma.template.create).not.toHaveBeenCalled();
  });
});

describe("TemplatesService.create — category translation", () => {
  it("submits a TRANSACTIONAL template as UTILITY", async () => {
    // Meta retired TRANSACTIONAL and 400s on it, but our seed and older rows
    // still use it — including order_confirmed_v2 in the demo workspace.
    const prisma = {
      // SP-19: no mirrored channel yet, so the legacy Integration row is used.
      channel: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      integration: { findFirst: jest.fn().mockResolvedValue({ pageId: "acc1", provider: "zernio" }) },
      template: { create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "t9", ...data })) },
    };
    const client = {
      createWhatsAppTemplate: jest
        .fn()
        .mockResolvedValue({ id: "m1", name: "order_confirmed_v2", status: "PENDING", language: "en" }),
    };
    const svc = new TemplatesService(
      prisma as unknown as PrismaService,
      client as unknown as ZernioClient,
    );

    const row = await svc.create("ws1", {
      name: "order_confirmed_v2",
      lang: "en",
      category: "TRANSACTIONAL",
      body: "Order confirmed",
    });

    expect(client.createWhatsAppTemplate.mock.calls[0][0].category).toBe("UTILITY");
    // Our own row keeps the label the user chose.
    expect(row.category).toBe("TRANSACTIONAL");
  });
});

describe("TemplatesService.update — edits reach Meta", () => {
  const build = (row: Record<string, unknown>) => {
    const prisma = {
      // SP-19: no mirrored channel yet, so the legacy Integration row is used.
      channel: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      integration: { findFirst: jest.fn().mockResolvedValue({ pageId: "acc1", provider: "zernio" }) },
      template: {
        findFirst: jest.fn().mockResolvedValue(row),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...row, ...data })),
      },
    };
    const client = {
      updateWhatsAppTemplate: jest
        .fn()
        .mockResolvedValue({ id: "meta-1", name: "order_update", status: "PENDING", language: "en" }),
    };
    const svc = new TemplatesService(
      prisma as unknown as PrismaService,
      client as unknown as ZernioClient,
    );
    return { svc, prisma, client };
  };

  it("sends a content edit to Meta and records the pending re-review", async () => {
    // A local-only edit would be pointless: the next list() reconciliation
    // overwrites our columns from Meta's components, silently discarding it.
    const { svc, client } = build({
      id: "t1",
      name: "order_update",
      lang: "en",
      category: "UTILITY",
      status: "approved",
      metaTemplateId: "meta-1",
    });

    const row = await svc.update("ws1", "t1", { body: "New body {{1}}" });

    expect(client.updateWhatsAppTemplate).toHaveBeenCalledWith(
      "acc1",
      "order_update",
      [{ type: "body", text: "New body {{1}}", example: { body_text: [["sample1"]] } }],
      // The row's language: Zernio needs it once the name has several.
      "en",
    );
    expect(row.status).toBe("pending");
  });

  it("edits a local-only row without contacting Meta", async () => {
    const { svc, client } = build({
      id: "t2",
      name: "greetings",
      lang: "en",
      category: "UTILITY",
      status: "local",
      metaTemplateId: null,
    });

    const row = await svc.update("ws1", "t2", { body: "Hi there" });

    expect(client.updateWhatsAppTemplate).not.toHaveBeenCalled();
    expect(row.status).toBe("local");
  });
});

describe("TemplatesService.duplicate", () => {
  it("makes the copy local — a duplicate has no Meta approval of its own", async () => {
    const prisma = {
      template: {
        findFirst: jest.fn().mockResolvedValue({
          id: "t1",
          name: "order_update",
          lang: "en",
          category: "UTILITY",
          status: "approved",
          metaTemplateId: "meta-1",
          uses: 4812,
          body: "Hi {{1}}",
        }),
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "t2", ...data })),
      },
    };
    const svc = new TemplatesService(
      prisma as unknown as PrismaService,
      {} as unknown as ZernioClient,
    );

    const copy = await svc.duplicate("ws1", "t1");

    expect(copy.status).toBe("local");
    expect(copy.metaTemplateId).toBeNull();
    expect(copy.uses).toBe(0);
    expect(copy.name).toBe("order_update_copy");
  });
});

describe("TemplatesService.remove", () => {
  const build = (row: Record<string, unknown>, deleteFails = false) => {
    const prisma = {
      // SP-19: no mirrored channel yet, so the legacy Integration row is used.
      channel: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      integration: { findFirst: jest.fn().mockResolvedValue({ pageId: "acc1", provider: "zernio" }) },
      template: {
        findFirst: jest.fn().mockResolvedValue(row),
        delete: jest.fn().mockResolvedValue({}),
      },
    };
    const client = {
      deleteWhatsAppTemplate: deleteFails
        ? jest.fn().mockRejectedValue(new Error("Meta rejected the delete"))
        : jest.fn().mockResolvedValue(undefined),
    };
    const svc = new TemplatesService(
      prisma as unknown as PrismaService,
      client as unknown as ZernioClient,
    );
    return { svc, prisma, client };
  };

  it("deletes at Meta too, so reconciliation cannot resurrect it", async () => {
    const { svc, prisma, client } = build({
      id: "t1",
      name: "order_update",
      lang: "en",
      metaTemplateId: "meta-1",
    });

    await svc.remove("ws1", "t1");

    expect(client.deleteWhatsAppTemplate).toHaveBeenCalledWith("acc1", "order_update");
    expect(prisma.template.delete).toHaveBeenCalledWith({ where: { id: "t1" } });
  });

  it("keeps our row when Meta refuses the delete", async () => {
    // Dropping the local row while Meta still has the template would make it
    // silently reappear on the next list().
    const { svc, prisma } = build(
      { id: "t1", name: "order_update", lang: "en", metaTemplateId: "meta-1" },
      true,
    );

    await expect(svc.remove("ws1", "t1")).rejects.toThrow(/could not delete/i);
    expect(prisma.template.delete).not.toHaveBeenCalled();
  });

  it("deletes a local-only row without calling Meta", async () => {
    const { svc, prisma, client } = build({
      id: "t2",
      name: "greetings",
      lang: "en",
      metaTemplateId: null,
    });

    await svc.remove("ws1", "t2");

    expect(client.deleteWhatsAppTemplate).not.toHaveBeenCalled();
    expect(prisma.template.delete).toHaveBeenCalled();
  });
});

describe("TemplatesService.list — write only on change", () => {
  it("does not touch the DB when Meta agrees with what we already stored", async () => {
    // list() runs on every Templates screen load. Writing a row per template
    // per read would mean N pointless UPDATEs on a page that only reads.
    const stored = {
      id: "t1",
      name: "order_update",
      lang: "en",
      category: "UTILITY",
      status: "approved",
      uses: 7,
      metaTemplateId: "meta-1",
      body: "Hi {{1}}",
      footer: null,
      headerType: null,
      headerContent: null,
      buttons: null,
    };
    const prisma = {
      // SP-19: no mirrored channel yet, so the legacy Integration row is used.
      channel: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      integration: { findFirst: jest.fn().mockResolvedValue({ pageId: "acc1", provider: "zernio" }) },
      template: {
        findMany: jest.fn().mockResolvedValue([stored]),
        update: jest.fn(),
        create: jest.fn(),
      },
    };
    const client = {
      whatsappTemplates: jest.fn().mockResolvedValue([
        {
          id: "meta-1",
          name: "order_update",
          language: "en",
          status: "APPROVED",
          category: "UTILITY",
          components: [{ type: "BODY", text: "Hi {{1}}" }],
        },
      ]),
    };
    const svc = new TemplatesService(
      prisma as unknown as PrismaService,
      client as unknown as ZernioClient,
    );

    const rows = await svc.list("ws1");

    expect(prisma.template.update).not.toHaveBeenCalled();
    expect(rows[0].status).toBe("approved");
    expect(rows[0].uses).toBe(7);
  });

  it("writes when Meta's verdict has actually changed", async () => {
    const prisma = {
      // SP-19: no mirrored channel yet, so the legacy Integration row is used.
      channel: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      integration: { findFirst: jest.fn().mockResolvedValue({ pageId: "acc1", provider: "zernio" }) },
      template: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "t1",
            name: "order_update",
            lang: "en",
            category: "UTILITY",
            status: "pending",
            uses: 0,
            metaTemplateId: "meta-1",
            body: "Hi {{1}}",
          },
        ]),
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn(),
      },
    };
    const client = {
      whatsappTemplates: jest.fn().mockResolvedValue([
        {
          id: "meta-1",
          name: "order_update",
          language: "en",
          status: "APPROVED",
          category: "UTILITY",
          components: [{ type: "BODY", text: "Hi {{1}}" }],
        },
      ]),
    };
    const svc = new TemplatesService(
      prisma as unknown as PrismaService,
      client as unknown as ZernioClient,
    );

    const rows = await svc.list("ws1");

    expect(prisma.template.update).toHaveBeenCalled();
    expect(rows[0].status).toBe("approved");
  });
});

describe("TemplatesService.create — Zernio's lowercase component contract", () => {
  const build = () => {
    const prisma = {
      // SP-19: no mirrored channel yet, so the legacy Integration row is used.
      channel: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      integration: { findFirst: jest.fn().mockResolvedValue({ pageId: "acc1", provider: "zernio" }) },
      template: { create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "t9", ...data })) },
    };
    const client = {
      createWhatsAppTemplate: jest
        .fn()
        .mockResolvedValue({ id: "m1", name: "x", status: "PENDING", language: "en" }),
    };
    const svc = new TemplatesService(
      prisma as unknown as PrismaService,
      client as unknown as ZernioClient,
    );
    return { svc, client };
  };

  it("lowercases a text header and its format", async () => {
    const { svc, client } = build();

    await svc.create("ws1", {
      name: "x",
      lang: "en",
      category: "UTILITY",
      headerType: "text",
      headerContent: "Your order",
      body: "Hi",
    });

    const sent = client.createWhatsAppTemplate.mock.calls[0][0];
    expect(sent.components[0]).toEqual({ type: "header", format: "text", text: "Your order" });
  });

  it("lowercases a media header format and passes the URL as header_handle", async () => {
    const { svc, client } = build();

    await svc.create("ws1", {
      name: "x",
      lang: "en",
      category: "UTILITY",
      headerType: "image",
      headerContent: "https://cdn.example/banner.png",
      body: "Hi",
    });

    const sent = client.createWhatsAppTemplate.mock.calls[0][0];
    expect(sent.components[0]).toEqual({
      type: "header",
      format: "image",
      example: { header_handle: ["https://cdn.example/banner.png"] },
    });
  });

  it("lowercases button types, which the UI supplies as QUICK_REPLY/URL", async () => {
    const { svc, client } = build();

    await svc.create("ws1", {
      name: "x",
      lang: "en",
      category: "UTILITY",
      body: "Hi",
      buttons: [
        { type: "QUICK_REPLY", text: "Thanks" },
        { type: "URL", text: "Track", url: "https://example.com" },
      ],
    });

    const sent = client.createWhatsAppTemplate.mock.calls[0][0];
    const buttons = sent.components.find((c: { type: string }) => c.type === "buttons");
    expect(buttons.buttons).toEqual([
      { type: "quick_reply", text: "Thanks" },
      { type: "url", text: "Track", url: "https://example.com" },
    ]);
  });
});

/**
 * AUTHENTICATION templates (one-time codes). Meta writes the message itself in
 * the template's language, so the CRM sends only the two options and the
 * copy-code button, in Meta's shape, and never a body text, header or label.
 */
describe("TemplatesService — AUTHENTICATION templates", () => {
  const build = (row?: Record<string, unknown>) => {
    const prisma = {
      // SP-19: no mirrored channel yet, so the legacy Integration row is used.
      channel: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      integration: { findFirst: jest.fn().mockResolvedValue({ pageId: "acc1", provider: "zernio" }) },
      template: {
        findFirst: jest.fn().mockResolvedValue(row ?? null),
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "t9", ...data })),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...row, ...data })),
      },
    };
    const client = {
      createWhatsAppTemplate: jest
        .fn()
        .mockResolvedValue({ id: "m1", name: "kewy_otp", status: "PENDING", language: "ar" }),
      updateWhatsAppTemplate: jest
        .fn()
        .mockResolvedValue({ id: "m1", name: "kewy_otp", status: "PENDING", language: "ar" }),
    };
    const svc = new TemplatesService(
      prisma as unknown as PrismaService,
      client as unknown as ZernioClient,
    );
    return { svc, prisma, client };
  };

  it("submits Meta's shape: a textless body, the expiry footer and a copy-code button with no label", async () => {
    const { svc, client, prisma } = build();

    const row = await svc.create("ws1", {
      name: "kewy_otp",
      lang: "ar",
      category: "AUTHENTICATION",
      authentication: { addSecurityRecommendation: true, codeExpirationMinutes: 5 },
    });

    const sent = client.createWhatsAppTemplate.mock.calls[0][0];
    expect(sent).toMatchObject({ accountId: "acc1", name: "kewy_otp", category: "AUTHENTICATION", language: "ar" });
    expect(sent.components).toEqual([
      { type: "body", add_security_recommendation: true },
      { type: "footer", code_expiration_minutes: 5 },
      { type: "buttons", buttons: [{ type: "otp", otp_type: "copy_code" }] },
    ]);
    expect(row.status).toBe("pending");
    expect(row.metaTemplateId).toBe("m1");
    // Meta's own text and button arrive with the next list read.
    expect(prisma.template.create.mock.calls[0][0].data).toMatchObject({
      category: "AUTHENTICATION",
      body: null,
      footer: null,
      headerType: null,
      headerMediaId: null,
      buttons: null,
    });
  });

  it("ignores a body, header, footer and buttons sent with one, and omits the footer without an expiry", async () => {
    const { svc, client } = build();

    await svc.create("ws1", {
      name: "kewy_otp",
      lang: "en",
      category: "AUTHENTICATION",
      body: "Your code is {{1}}",
      footer: "Kewy",
      headerType: "text",
      headerContent: "Code",
      buttons: [{ type: "QUICK_REPLY", text: "Thanks" }],
      authentication: { addSecurityRecommendation: false, codeExpirationMinutes: null },
    });

    expect(client.createWhatsAppTemplate.mock.calls[0][0].components).toEqual([
      { type: "body", add_security_recommendation: false },
      { type: "buttons", buttons: [{ type: "otp", otp_type: "copy_code" }] },
    ]);
  });

  it("adds the security line by default when the options are left out", async () => {
    const { svc, client } = build();

    await svc.create("ws1", { name: "kewy_otp", lang: "en", category: "AUTHENTICATION" });

    expect(client.createWhatsAppTemplate.mock.calls[0][0].components[0]).toEqual({
      type: "body",
      add_security_recommendation: true,
    });
  });

  it("an edit of its options reaches Meta for the row's language, and keeps Meta's stored text", async () => {
    const { svc, client, prisma } = build({
      id: "t1",
      name: "kewy_otp",
      lang: "ar",
      category: "AUTHENTICATION",
      status: "approved",
      metaTemplateId: "m1",
      body: "*{{1}}* هو رمز التحقق الخاص بك.",
      footer: "تنتهي صلاحية هذا الرمز خلال 5 دقائق.",
    });

    const row = await svc.update("ws1", "t1", {
      authentication: { addSecurityRecommendation: true, codeExpirationMinutes: 10 },
    });

    expect(client.updateWhatsAppTemplate).toHaveBeenCalledWith(
      "acc1",
      "kewy_otp",
      [
        { type: "body", add_security_recommendation: true },
        { type: "footer", code_expiration_minutes: 10 },
        { type: "buttons", buttons: [{ type: "otp", otp_type: "copy_code" }] },
      ],
      "ar",
    );
    expect(row.status).toBe("pending");
    const data = prisma.template.update.mock.calls[0][0].data;
    expect(data.body).toBeUndefined();
    expect(data.footer).toBeUndefined();
    expect(data.buttons).toBeUndefined();
  });

  it("a body edit without its options changes nothing at Meta", async () => {
    // Meta owns the text; sending defaults here would silently drop the expiry line.
    const { svc, client } = build({
      id: "t1",
      name: "kewy_otp",
      lang: "en",
      category: "AUTHENTICATION",
      status: "approved",
      metaTemplateId: "m1",
    });

    await svc.update("ws1", "t1", { body: "Something else" });

    expect(client.updateWhatsAppTemplate).not.toHaveBeenCalled();
  });
});

describe("TemplatesService.create — Meta requires sample values", () => {
  const build = () => {
    const prisma = {
      // SP-19: no mirrored channel yet, so the legacy Integration row is used.
      channel: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      integration: { findFirst: jest.fn().mockResolvedValue({ pageId: "acc1", provider: "zernio" }) },
      template: { create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "t9", ...data })) },
    };
    const client = {
      createWhatsAppTemplate: jest
        .fn()
        .mockResolvedValue({ id: "m1", name: "x", status: "PENDING", language: "en" }),
    };
    const svc = new TemplatesService(
      prisma as unknown as PrismaService,
      client as unknown as ZernioClient,
    );
    return { svc, client };
  };

  const bodyOf = (client: { createWhatsAppTemplate: jest.Mock }) =>
    client.createWhatsAppTemplate.mock.calls[0][0].components.find(
      (c: { type: string }) => c.type === "body",
    );

  it("supplies one sample per body variable", async () => {
    // Live-verified 2026-08-28: submitting a body with {{1}} and NO
    // example.body_text comes straight back REJECTED from Meta.
    const { svc, client } = build();

    await svc.create("ws1", {
      name: "x",
      lang: "en",
      category: "UTILITY",
      body: "Hi {{1}}, your order {{2}} is ready.",
    });

    // Meta's shape is an array of arrays — one inner array per variable set.
    expect(bodyOf(client).example.body_text).toHaveLength(1);
    expect(bodyOf(client).example.body_text[0]).toHaveLength(2);
  });

  it("sends no example block when the body has no variables", async () => {
    const { svc, client } = build();

    await svc.create("ws1", {
      name: "x",
      lang: "en",
      category: "UTILITY",
      body: "hello sir how are you",
    });

    expect(bodyOf(client).example).toBeUndefined();
  });

  it("counts distinct placeholders, not repeats", async () => {
    const { svc, client } = build();

    await svc.create("ws1", {
      name: "x",
      lang: "en",
      category: "UTILITY",
      body: "Hi {{1}}, we will see you {{2}}. Bye {{1}}.",
    });

    expect(bodyOf(client).example.body_text[0]).toHaveLength(2);
  });

  it("prefers caller-supplied samples over generated ones", async () => {
    const { svc, client } = build();

    await svc.create("ws1", {
      name: "x",
      lang: "en",
      category: "UTILITY",
      body: "Hi {{1}}, order {{2}}",
      bodyExamples: ["Ashraf", "ORD-99"],
    });

    expect(bodyOf(client).example.body_text[0]).toEqual(["Ashraf", "ORD-99"]);
  });

  it("supplies a sample for a variable in a text header", async () => {
    const { svc, client } = build();

    await svc.create("ws1", {
      name: "x",
      lang: "en",
      category: "UTILITY",
      headerType: "text",
      headerContent: "Order {{1}}",
      body: "hello",
    });

    const header = client.createWhatsAppTemplate.mock.calls[0][0].components.find(
      (c: { type: string }) => c.type === "header",
    );
    expect(header.example.header_text).toHaveLength(1);
  });
});

describe("TemplatesService.list — surfaces Meta's rejection reason", () => {
  const build = (meta: Array<Record<string, unknown>>, local: Array<Record<string, unknown>> = []) => {
    const prisma = {
      // SP-19: no mirrored channel yet, so the legacy Integration row is used.
      channel: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      integration: { findFirst: jest.fn().mockResolvedValue({ pageId: "acc1", provider: "zernio" }) },
      template: {
        findMany: jest.fn().mockResolvedValue(local),
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "new", ...data })),
      },
    };
    const client = { whatsappTemplates: jest.fn().mockResolvedValue(meta) };
    const svc = new TemplatesService(
      prisma as unknown as PrismaService,
      client as unknown as ZernioClient,
    );
    return { svc, prisma };
  };

  it("records why Meta rejected a template", async () => {
    // Without this the screen shows a bare "rejected" and the user has no idea
    // that, say, the variables had no sample values.
    const { svc } = build([
      {
        id: "meta-1",
        name: "invoice_due",
        language: "en",
        status: "REJECTED",
        category: "UTILITY",
        rejected_reason: "INVALID_FORMAT",
      },
    ]);

    const rows = await svc.list("ws1");

    expect(rows[0].status).toBe("rejected");
    expect(rows[0].metaRejectionReason).toBe("INVALID_FORMAT");
  });

  it("clears a stale reason once Meta approves", async () => {
    const { svc } = build(
      [
        {
          id: "meta-1",
          name: "invoice_due",
          language: "en",
          status: "APPROVED",
          category: "UTILITY",
        },
      ],
      [
        {
          id: "t1",
          name: "invoice_due",
          lang: "en",
          category: "UTILITY",
          status: "rejected",
          uses: 0,
          metaTemplateId: "meta-1",
          metaRejectionReason: "INVALID_FORMAT",
        },
      ],
    );

    const rows = await svc.list("ws1");

    expect(rows[0].status).toBe("approved");
    expect(rows[0].metaRejectionReason).toBeNull();
  });
});

describe("template create with headerMediaId submits header_handle from the library file", () => {
  const MB = 1024 * 1024;
  const library = [
    { id: "img", workspaceId: "ws1", mimeType: "image/jpeg", sizeBytes: 2 * MB, uploadedById: "u" },
    { id: "bigimg", workspaceId: "ws1", mimeType: "image/png", sizeBytes: 6 * MB, uploadedById: "u" },
    { id: "pdf", workspaceId: "ws1", mimeType: "application/pdf", sizeBytes: 90 * MB, uploadedById: "u" },
    { id: "foreign", workspaceId: "ws2", mimeType: "image/jpeg", sizeBytes: 1, uploadedById: "u" },
  ];
  const build = (row?: Record<string, unknown>) => {
    const prisma: any = {
      channel: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      integration: { findFirst: jest.fn().mockResolvedValue({ pageId: "acc1" }) },
      template: {
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "t9", ...data })),
        findFirst: jest.fn().mockResolvedValue(row ?? null),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...row, ...data })),
      },
      // SP-13 M1: the header write locks the media row and re-reads it.
      media: {
        findFirst: jest.fn(async ({ where }: any) =>
          library.find((x) => x.id === where.id && x.workspaceId === where.workspaceId) ?? null,
        ),
      },
      $executeRaw: jest.fn(async () => 0),
    };
    prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
    const client = {
      createWhatsAppTemplate: jest.fn().mockResolvedValue({ id: "m1", name: "x", status: "PENDING", language: "en" }),
      updateWhatsAppTemplate: jest.fn().mockResolvedValue({ id: "m1", name: "x", status: "PENDING", language: "en" }),
    };
    const media = {
      get: jest.fn(async (ws: string, id: string) => {
        const m = library.find((x) => x.id === id && x.workspaceId === ws);
        if (!m) throw new NotFoundException("Media not found");
        return m;
      }),
      resolveExternalUrl: jest.fn(async (_ws: string, id: string) => `https://cdn.example/${id}?sig`),
    };
    const svc = new TemplatesService(
      prisma as unknown as PrismaService,
      client as unknown as ZernioClient,
      media as never,
    );
    return { svc, prisma, client, media };
  };
  const base = { name: "x", lang: "en", category: "MARKETING", body: "Hi" };
  const viewer = { userId: "u1" } as never;

  it("submits the library file's link as header_handle and stores headerMediaId (headerContent null)", async () => {
    const { svc, client, prisma, media } = build();
    const row = await svc.create("ws1", { ...base, headerType: "image", headerMediaId: "img" }, viewer);
    expect(media.get).toHaveBeenCalledWith("ws1", "img", viewer);
    expect(media.resolveExternalUrl).toHaveBeenCalledWith("ws1", "img", 3600);
    expect(client.createWhatsAppTemplate.mock.calls[0][0].components[0]).toEqual({
      type: "header",
      format: "image",
      example: { header_handle: ["https://cdn.example/img?sig"] },
    });
    const data = prisma.template.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ headerType: "image", headerMediaId: "img", headerContent: null });
    expect(row.headerMediaId).toBe("img");
  });

  it("a document header takes a PDF up to 100 MB", async () => {
    const { svc, client } = build();
    await svc.create("ws1", { ...base, headerType: "document", headerMediaId: "pdf" });
    expect(client.createWhatsAppTemplate.mock.calls[0][0].components[0]).toMatchObject({ format: "document" });
  });

  it("a foreign media id -> 404, nothing submitted", async () => {
    const { svc, client, prisma } = build();
    await expect(svc.create("ws1", { ...base, headerType: "image", headerMediaId: "foreign" })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(client.createWhatsAppTemplate).not.toHaveBeenCalled();
    expect(prisma.template.create).not.toHaveBeenCalled();
  });

  it("a kind mismatch -> 400 templates.header_media_mismatch; text/none headers take no media", async () => {
    const { svc, client } = build();
    for (const headerType of ["video", "document", "text", "none"]) {
      await expect(svc.create("ws1", { ...base, headerType, headerMediaId: "img" })).rejects.toMatchObject({
        message: "templates.header_media_mismatch",
      });
    }
    await expect(svc.create("ws1", { ...base, headerMediaId: "img" })).rejects.toMatchObject({
      message: "templates.header_media_mismatch",
    });
    expect(client.createWhatsAppTemplate).not.toHaveBeenCalled();
  });

  it("over the WhatsApp header limit -> 400 templates.header_media_too_large {limit}", async () => {
    const { svc, client } = build();
    await expect(svc.create("ws1", { ...base, headerType: "image", headerMediaId: "bigimg" })).rejects.toMatchObject({
      response: { message: "templates.header_media_too_large", limit: 5 * MB },
    });
    expect(client.createWhatsAppTemplate).not.toHaveBeenCalled();
  });

  it('headerType "none" sends no header and stores none', async () => {
    const { svc, client, prisma } = build();
    await svc.create("ws1", { ...base, headerType: "none", headerContent: "ignored" });
    expect(client.createWhatsAppTemplate.mock.calls[0][0].components.map((c: any) => c.type)).toEqual(["body"]);
    expect(prisma.template.create.mock.calls[0][0].data).toMatchObject({
      headerType: null,
      headerContent: null,
      headerMediaId: null,
    });
  });

  it("PATCH swaps the header file, resubmits it to Meta and stores the new id", async () => {
    const existing = {
      id: "t1", name: "x", lang: "en", category: "MARKETING", status: "approved", body: "Hi",
      headerType: "document", headerMediaId: "old", metaTemplateId: "meta-1",
    };
    const { svc, client, prisma, media } = build(existing);
    await svc.update("ws1", "t1", { headerType: "image", headerMediaId: "img" }, viewer);
    expect(media.get).toHaveBeenCalledWith("ws1", "img", viewer);
    expect(client.updateWhatsAppTemplate.mock.calls[0][2][0]).toEqual({
      type: "header",
      format: "image",
      example: { header_handle: ["https://cdn.example/img?sig"] },
    });
    expect(prisma.template.update.mock.calls[0][0].data).toMatchObject({
      headerType: "image",
      headerMediaId: "img",
      headerContent: null,
    });
  });

  it("PATCH to a text or none header clears headerMediaId; a foreign id is 404", async () => {
    const existing = {
      id: "t1", name: "x", lang: "en", category: "MARKETING", status: "local", body: "Hi",
      headerType: "image", headerMediaId: "img", metaTemplateId: null,
    };
    const { svc, prisma } = build(existing);
    await svc.update("ws1", "t1", { headerType: "none" });
    expect(prisma.template.update.mock.calls[0][0].data).toMatchObject({ headerType: null, headerMediaId: null, headerContent: null });
    await svc.update("ws1", "t1", { headerType: "text", headerContent: "Hello" });
    expect(prisma.template.update.mock.calls[1][0].data).toMatchObject({ headerType: "text", headerMediaId: null, headerContent: "Hello" });
    await expect(svc.update("ws1", "t1", { headerMediaId: "foreign" })).rejects.toBeInstanceOf(NotFoundException);
  });

  it("PATCH that leaves the header alone keeps headerMediaId and re-sends the stored file", async () => {
    const existing = {
      id: "t1", name: "x", lang: "en", category: "MARKETING", status: "approved", body: "Hi",
      headerType: "image", headerMediaId: "img", metaTemplateId: "meta-1",
    };
    const { svc, client, prisma } = build(existing);
    await svc.update("ws1", "t1", { body: "Hello" });
    expect(client.updateWhatsAppTemplate.mock.calls[0][2][0]).toMatchObject({
      format: "image",
      example: { header_handle: ["https://cdn.example/img?sig"] },
    });
    expect(prisma.template.update.mock.calls[0][0].data.headerMediaId).toBeUndefined();
  });

  it("saving a header file takes the media lock in the same transaction as the write", async () => {
    const { svc, prisma } = build();
    const order: string[] = [];
    prisma.$executeRaw.mockImplementation(async (s: TemplateStringsArray, ...v: any[]) => {
      order.push(`${s.join("?")}|${v.join(",")}`);
      return 0;
    });
    prisma.template.create.mockImplementation(({ data }: any) => {
      order.push("create");
      return Promise.resolve({ id: "t9", ...data });
    });
    await svc.create("ws1", { ...base, headerType: "image", headerMediaId: "img" });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["SELECT pg_advisory_xact_lock(hashtext(?))|media:img", "create"]);
  });

  it("a file deleted between the check and the write -> 404, nothing stored", async () => {
    const { svc, prisma } = build();
    prisma.media.findFirst.mockResolvedValueOnce(null);
    await expect(svc.create("ws1", { ...base, headerType: "image", headerMediaId: "img" })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.template.create).not.toHaveBeenCalled();
  });

  it("a media header with neither a file nor a sample URL -> 400 templates.header_media_required", async () => {
    const { svc, client, prisma } = build({
      id: "t1", name: "x", lang: "en", category: "MARKETING", status: "approved", body: "Hi",
      headerType: "image", headerMediaId: "img", metaTemplateId: "meta-1",
    });
    for (const headerType of ["image", "video", "document"]) {
      await expect(svc.create("ws1", { ...base, headerType })).rejects.toMatchObject({
        response: { statusCode: 400, message: "templates.header_media_required" },
      });
    }
    // clearing the file on a media header without switching the type
    await expect(svc.update("ws1", "t1", { headerMediaId: null })).rejects.toMatchObject({
      response: { message: "templates.header_media_required" },
    });
    expect(client.createWhatsAppTemplate).not.toHaveBeenCalled();
    expect(client.updateWhatsAppTemplate).not.toHaveBeenCalled();
    expect(prisma.template.update).not.toHaveBeenCalled();
    // a legacy sample URL still counts as a sample
    await expect(svc.create("ws1", { ...base, headerType: "image", headerContent: "https://cdn/x.png" })).resolves.toBeTruthy();
  });
});

// ─── SP-14 Task 2: paused / disabled and template quality ───────────────────
describe("SP-14 template status and quality", () => {
  const build = (meta: Array<Record<string, unknown>>, local: Array<Record<string, unknown>> = []) => {
    const prisma = {
      channel: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      integration: { findFirst: jest.fn().mockResolvedValue({ pageId: "acc1" }) },
      template: {
        findMany: jest.fn().mockResolvedValue(local),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve(data)),
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "new", ...data })),
      },
    };
    const client = { whatsappTemplates: jest.fn().mockResolvedValue(meta) };
    const svc = new TemplatesService(prisma as unknown as PrismaService, client as unknown as ZernioClient);
    return { svc, prisma, client };
  };
  const m = (name: string, status: string, extra: Record<string, unknown> = {}) => ({
    id: `meta-${name}`,
    name,
    language: "en",
    status,
    category: "MARKETING",
    components: [{ type: "BODY", text: "Hi" }],
    ...extra,
  });

  it("paused and disabled map from every source: the Zernio list", async () => {
    const { svc } = build([
      m("a", "PAUSED"),
      m("b", "DISABLED"),
      m("c", "IN_APPEAL"),
      m("d", "PENDING_DELETION"),
      m("e", "APPROVED"),
      m("f", "REJECTED"),
      m("g", "SOMETHING_NEW"),
      m("h", "paused"),
    ]);
    const rows = await svc.list("ws1");
    expect(Object.fromEntries(rows.map((r) => [r.name, r.status]))).toEqual({
      a: "paused",
      b: "disabled",
      c: "pending",
      d: "pending",
      e: "approved",
      f: "rejected",
      g: "pending",
      h: "paused",
    });
  });

  it("reconcile writes quality: the score, UNKNOWN as NOT_RATED, absent clears it (final review M5)", async () => {
    const local = [
      { id: "t1", name: "a", lang: "en", category: "MARKETING", status: "approved", uses: 0, metaTemplateId: "meta-a", body: "Hi", quality: null },
      { id: "t2", name: "b", lang: "en", category: "MARKETING", status: "approved", uses: 0, metaTemplateId: "meta-b", body: "Hi", quality: null },
      { id: "t3", name: "c", lang: "en", category: "MARKETING", status: "approved", uses: 0, metaTemplateId: "meta-c", body: "Hi", quality: "RED" },
    ];
    const { svc, prisma } = build(
      [m("a", "APPROVED", { quality_score: { score: "YELLOW" } }), m("b", "APPROVED", { quality_score: { score: "UNKNOWN" } }), m("c", "APPROVED"), m("n", "APPROVED", { quality_score: { score: "GREEN" } })],
      local,
    );
    const rows = await svc.list("ws1");
    const by = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(by.a.quality).toBe("YELLOW");
    expect(by.b.quality).toBe("NOT_RATED");
    // Absent: the provider no longer reports a score, so the old one is cleared (R1: never kept as current).
    expect(by.c.quality).toBeNull();
    const updated = prisma.template.update.mock.calls.map((c: any) => c[0].where.id);
    expect(updated.sort()).toEqual(["t1", "t2", "t3"]);
    expect(prisma.template.update.mock.calls.find((c: any) => c[0].where.id === "t3")[0].data.quality).toBeNull();
    expect(prisma.template.create.mock.calls[0][0].data.quality).toBe("GREEN");
    // Each listed row says where its quality came from and when it was read.
    expect(by.a.qualitySource).toBe("zernio_passthrough");
    expect(typeof by.a.qualityReadAt).toBe("string");
    expect(by.c.qualitySource).toBeNull();
    expect(by.n.qualitySource).toBe("zernio_passthrough");
  });

  it("an already-unknown quality with no score is not rewritten", async () => {
    const local = [{ id: "t1", name: "a", lang: "en", category: "MARKETING", status: "approved", uses: 0, metaTemplateId: "meta-a", body: "Hi", quality: null }];
    const { svc, prisma } = build([m("a", "APPROVED")], local);
    await svc.list("ws1");
    expect(prisma.template.update).not.toHaveBeenCalled();
  });

  it("a failed list read keeps the stored quality but marks it as not read now", async () => {
    const local = [{ id: "t1", name: "a", lang: "en", category: "MARKETING", status: "approved", uses: 0, metaTemplateId: "meta-a", body: "Hi", quality: "GREEN" }];
    const { svc, client } = build([], local);
    client.whatsappTemplates.mockRejectedValueOnce(new Error("down"));
    const rows = await svc.list("ws1");
    expect(rows[0]).toMatchObject({ quality: "GREEN", qualityReadAt: null });
  });

  it("reconcileFromList reconciles a list already read, without a Zernio call", async () => {
    const local = [{ id: "t1", name: "a", lang: "en", category: "MARKETING", status: "approved", uses: 0, metaTemplateId: "meta-a", body: "Hi", quality: null }];
    const { svc, prisma, client } = build([], local);
    const rows = await svc.reconcileFromList("ws1", [m("a", "PAUSED", { quality_score: { score: "RED" } })] as never);
    expect(client.whatsappTemplates).not.toHaveBeenCalled();
    expect(prisma.template.findMany).toHaveBeenCalledWith({ where: { workspaceId: "ws1" }, orderBy: { createdAt: "desc" } });
    expect(rows[0]).toMatchObject({ status: "paused", quality: "RED" });
  });
});
