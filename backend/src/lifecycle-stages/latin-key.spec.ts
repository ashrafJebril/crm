import { isValidKey, latinKey, transliterate, uniqueKey } from "./latin-key";

describe("latin keys", () => {
  it("transliterates Arabic and drops diacritics", () => {
    expect(transliterate("عميل مُهتم")).toBe("amyl mhtm");
    expect(transliterate("٣ أيام")).toBe("3 ayam");
  });

  it("slugs English and Arabic labels", () => {
    expect(latinKey("Hot Lead!")).toBe("hot_lead");
    expect(latinKey("عميل جديد")).toBe("amyl_jdyd");
    expect(latinKey("Café Owner")).toBe("cafe_owner");
    expect(latinKey("2024 leads", "stage")).toBe("stage_2024_leads");
    expect(latinKey("؟؟")).toBe("");
    expect(latinKey("a".repeat(60)).length).toBe(40);
    expect(latinKey("a".repeat(100), "f", 80).length).toBe(80);
  });

  it("validates explicit keys", () => {
    expect(isValidKey("hot_lead")).toBe(true);
    expect(isValidKey("Hot")).toBe(false);
    expect(isValidKey("1lead")).toBe(false);
    expect(isValidKey("")).toBe(false);
    expect(isValidKey(5)).toBe(false);
  });

  it("suffixes taken keys", () => {
    expect(uniqueKey("lead", new Set(["lead", "lead_2"]))).toBe("lead_3");
    expect(uniqueKey("x", new Set())).toBe("x");
    expect(uniqueKey("a".repeat(40), new Set(["a".repeat(40)])).length).toBe(40);
  });
});
