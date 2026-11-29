import { ValidationPipe } from "@nestjs/common";
import { UpdateToolDto } from "./l-config.controller";

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
const run = (value: unknown) => pipe.transform(value, { type: "body", metatype: UpdateToolDto });

describe("UpdateToolDto", () => {
  it("accepts null header values (keep the saved value)", async () => {
    const body = { headers: { "x-api-key": null, "x-new": "v" } };
    await expect(run(body)).resolves.toMatchObject(body);
  });

  it("accepts a partial body and an explicit null body_template", async () => {
    await expect(run({ description: "d" })).resolves.toMatchObject({ description: "d" });
    await expect(run({ body_template: null })).resolves.toMatchObject({ body_template: null });
  });

  it("rejects an unknown field and a bad method", async () => {
    await expect(run({ bogus: 1 })).rejects.toBeDefined();
    await expect(run({ method: "TRACE" })).rejects.toBeDefined();
  });

  it("rejects headers that are not an object", async () => {
    await expect(run({ headers: "x" })).rejects.toBeDefined();
  });
});
