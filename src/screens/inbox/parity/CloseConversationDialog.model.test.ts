import { describe, expect, it } from "vitest";
import { closeBody, closeRequirements, normalizeMode } from "./CloseConversationDialog.model";

describe("close dialog model", () => {
  it("normalizes unknown modes to off", () => {
    expect(normalizeMode("optional")).toBe("optional");
    expect(normalizeMode("category_required")).toBe("category_required");
    expect(normalizeMode("all_required")).toBe("all_required");
    expect(normalizeMode("whatever")).toBe("off");
    expect(normalizeMode(null)).toBe("off");
  });

  it("off hides notes and always allows closing", () => {
    expect(closeRequirements("off", { categoryId: null, summary: null })).toEqual({
      showNotes: false,
      needsCategory: false,
      needsSummary: false,
      canSubmit: true,
    });
  });

  it("optional shows notes but requires nothing", () => {
    const r = closeRequirements("optional", { categoryId: null, summary: "" });
    expect(r.showNotes).toBe(true);
    expect(r.canSubmit).toBe(true);
  });

  it("category_required needs a category only", () => {
    expect(closeRequirements("category_required", { categoryId: null, summary: "x" }).canSubmit).toBe(false);
    expect(closeRequirements("category_required", { categoryId: "c1", summary: null }).canSubmit).toBe(true);
  });

  it("all_required needs a category and a non-blank summary", () => {
    expect(closeRequirements("all_required", { categoryId: "c1", summary: "   " }).canSubmit).toBe(false);
    expect(closeRequirements("all_required", { categoryId: null, summary: "done" }).canSubmit).toBe(false);
    expect(closeRequirements("all_required", { categoryId: "c1", summary: "done" })).toMatchObject({ needsCategory: true, needsSummary: true, canSubmit: true });
  });

  it("builds the close body without empty fields and trims the summary", () => {
    expect(closeBody(null, "  ")).toEqual({});
    expect(closeBody("c1", "  paid  ")).toEqual({ categoryId: "c1", summary: "paid" });
  });
});
