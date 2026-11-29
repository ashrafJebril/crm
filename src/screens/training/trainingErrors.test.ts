import { describe, expect, it } from "vitest";
import { ApiError } from "@/api/client";
import { makeTx } from "@/lib/tx";
import type { Message } from "@/lib/types";
import { canFlag, trainingErrorText } from "./trainingErrors";

const en = makeTx("en");
const ar = makeTx("ar");
const ARABIC = /[؀-ۿ]/;
const msg = (o: Partial<Message>) => ({ from: "ai", lMessageId: "l1", agent: "kewy-ai", ...o }) as Message;
const apiErr = (key: string, status = 409) => new ApiError(key, status, undefined, { statusCode: status, message: key });

describe("canFlag", () => {
  it("is true only for a non-shadow AI message with an lMessageId", () => {
    expect(canFlag(msg({}))).toBe(true);
    expect(canFlag(msg({ from: "human" }))).toBe(false);
    expect(canFlag(msg({ from: "them" }))).toBe(false);
    expect(canFlag(msg({ lMessageId: null }))).toBe(false);
    expect(canFlag(msg({ lMessageId: undefined }))).toBe(false);
    expect(canFlag(msg({ agent: "kewy-ai (shadow)" }))).toBe(false);
  });
});

describe("trainingErrorText", () => {
  const keys = [
    "training.message_not_found",
    "training.not_flaggable",
    "training.already_flagged",
    "training.flag_not_found",
    "training.flag_not_open",
    "training.draft_failed",
    "training.correction_not_found",
    "training.agent_not_found",
    "training.agent_off",
    "training.workspace_not_found",
  ];
  it("returns Arabic for every known key", () => {
    for (const k of keys) expect(trainingErrorText(apiErr(k), ar)).toMatch(ARABIC);
  });
  it("falls back to a generic message for an unknown key or non-ApiError", () => {
    const generic = trainingErrorText(apiErr("training.nope", 502), en);
    expect(generic).toMatch(/went wrong/i);
    expect(trainingErrorText(new Error("x"), en)).toBe(generic);
    expect(trainingErrorText(apiErr("training.nope", 502), ar)).toMatch(ARABIC);
  });
});
