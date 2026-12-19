import { BadRequestException, ConflictException } from "@nestjs/common";
import { CustomFieldsService, fieldWhere, validateValue } from "./custom-fields.service";
import { WORKFLOW_TRIGGER_EVENT } from "../workflows/workflow-events";

describe("custom fields — parity types, keys and triggers", () => {
  const def = (type: string) => ({ type, options: null, key: "k" });

  it("validates email, url and time", () => {
    expect(validateValue(def("email"), " Sara@Example.COM ")).toBe("sara@example.com");
    expect(() => validateValue(def("email"), "nope")).toThrow(BadRequestException);
    expect(validateValue(def("url"), "https://kewy.io/x")).toBe("https://kewy.io/x");
    expect(() => validateValue(def("url"), "kewy.io")).toThrow(BadRequestException);
    expect(() => validateValue(def("url"), "javascript:alert(1)")).toThrow(BadRequestException);
    expect(validateValue(def("time"), "9:05")).toBe("09:05");
    expect(validateValue(def("time"), "٢٣:٤٥")).toBe("23:45");
    expect(() => validateValue(def("time"), "24:00")).toThrow(BadRequestException);
    expect(() => validateValue(def("time"), 930)).toThrow(BadRequestException);
  });

  it("filters the new types", () => {
    expect(fieldWhere({ id: "d", type: "email" }, "eq", "A@B.io")).toEqual({
      fieldValues: { some: { defId: "d", value: { equals: "a@b.io" } } },
    });
    expect(fieldWhere({ id: "d", type: "url" }, "contains", "kewy")).toEqual({
      fieldValues: { some: { defId: "d", value: { string_contains: "kewy" } } },
    });
    expect(fieldWhere({ id: "d", type: "time" }, "gt", "09:00")).toEqual({
      fieldValues: { some: { defId: "d", value: { gt: "09:00" } } },
    });
    expect(() => fieldWhere({ id: "d", type: "time" }, "gt", "9am")).toThrow(BadRequestException);
  });

  const build = () => {
    const prisma: any = {
      customFieldDef: {
        findMany: jest.fn().mockResolvedValue([{ key: "city" }]),
        create: jest.fn(async ({ data }: any) => ({ id: "new", ...data })),
      },
      customFieldValue: {
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn((a: any) => ({ op: "upsert", ...a })),
        deleteMany: jest.fn((a: any) => ({ op: "delete", ...a })),
      },
      contact: {
        findFirst: jest.fn().mockResolvedValue({ id: "c1" }),
        findMany: jest.fn().mockResolvedValue([
          { id: "c1", name: "S", firstName: null, lastName: null, phone: null, email: null, lifecycle: "lead", tags: "[]", ownerId: null, blockedAt: null, fieldValues: [{ value: "Irbid", def: { key: "city", archivedAt: null } }] },
        ]),
      },
      $transaction: jest.fn(async (ops: unknown[]) => Promise.all(ops)),
    };
    const events = { emit: jest.fn() };
    return { prisma, events, svc: new CustomFieldsService(prisma, events as never) };
  };

  it("accepts an explicit latin key; rejects malformed or taken keys", async () => {
    const { svc } = build();
    expect((await svc.create("ws1", { label: "المدينة", labelAr: "المدينة", type: "text", key: "home_city" })).key).toBe("home_city");
    await expect(svc.create("ws1", { label: "City", labelAr: "م", type: "text", key: "city" })).rejects.toBeInstanceOf(ConflictException);
    await expect(svc.create("ws1", { label: "City", labelAr: "م", type: "text", key: "City Name" })).rejects.toBeInstanceOf(BadRequestException);
    expect((await svc.create("ws1", { label: "المدينة", labelAr: "المدينة", type: "email" })).key).toBe("almdyna");
  });

  it("emits contact_field_updated for each value that really changed", async () => {
    const { svc, prisma, events } = build();
    prisma.customFieldDef.findMany.mockImplementation(async (a: any) =>
      a.where?.id
        ? [
            { id: "d1", key: "city", type: "text", options: null },
            { id: "d2", key: "vip", type: "boolean", options: null },
            { id: "d3", key: "note", type: "text", options: null },
          ]
        : [],
    );
    prisma.customFieldValue.findMany.mockResolvedValueOnce([
      { defId: "d1", value: "Amman" },
      { defId: "d2", value: true },
    ]);
    await svc.setForContact("ws1", "c1", { d1: "Irbid", d2: true, d3: null });
    const p = events.emit.mock.calls
      .filter(([n, e]) => n === WORKFLOW_TRIGGER_EVENT && e.triggerType === "contact_field_updated")
      .map(([, e]) => e.payload);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ field: "city", value: "Irbid", oldValue: "Amman", contact: { id: "c1", fields: { city: "Irbid" } } });
  });

  it("emits on clear and never with emitTriggers:false", async () => {
    const { svc, prisma, events } = build();
    prisma.customFieldDef.findMany.mockImplementation(async (a: any) => (a.where?.id ? [{ id: "d1", key: "city", type: "text", options: null }] : []));
    prisma.customFieldValue.findMany.mockResolvedValueOnce([{ defId: "d1", value: "Amman" }]);
    await svc.setForContact("ws1", "c1", { d1: null }, { emitTriggers: false });
    expect(events.emit).not.toHaveBeenCalled();
    prisma.customFieldValue.findMany.mockResolvedValueOnce([{ defId: "d1", value: "Amman" }]);
    await svc.setForContact("ws1", "c1", { d1: null });
    expect(events.emit.mock.calls[0][1].payload).toMatchObject({ field: "city", value: null, oldValue: "Amman" });
  });
});
