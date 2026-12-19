import { AskQuestionConfig } from "../workflow-steps";
import { questionText, validateAnswer } from "./ask-question";

const q = (over: Partial<AskQuestionConfig>): AskQuestionConfig => ({ text: "?", type: "text", timeoutMinutes: 60, ...over });

describe("ask_question", () => {
  it("lists choices as a numbered menu", () => {
    expect(questionText(q({ type: "choice", options: ["Yes", "No"] }), "Interested?")).toBe("Interested?\n\n1. Yes\n2. No");
    expect(questionText(q({ type: "text" }), "Name?")).toBe("Name?");
  });

  it.each([
    ["text", q({}), "  hello ", { valid: true, value: "hello" }],
    ["empty is invalid", q({}), "   ", { valid: false, reason: "empty" }],
    ["number", q({ type: "number" }), "1,250", { valid: true, value: 1250 }],
    ["number (Arabic-Indic)", q({ type: "number" }), "٤٢", { valid: true, value: 42 }],
    ["number below min", q({ type: "number", min: 1 }), "0", { valid: false, reason: "below_min" }],
    ["number above max", q({ type: "number", max: 5 }), "6", { valid: false, reason: "above_max" }],
    ["not a number", q({ type: "number" }), "ten", { valid: false, reason: "not_a_number" }],
    ["email", q({ type: "email" }), "Sara@Example.COM", { valid: true, value: "sara@example.com" }],
    ["bad email", q({ type: "email" }), "sara@", { valid: false, reason: "not_an_email" }],
    ["phone", q({ type: "phone" }), "+962 (79) 123-4567", { valid: true, value: "+962791234567" }],
    ["phone (Arabic-Indic)", q({ type: "phone" }), "٠٧٩١٢٣٤٥٦٧", { valid: true, value: "0791234567" }],
    ["bad phone", q({ type: "phone" }), "12", { valid: false, reason: "not_a_phone" }],
    ["url without scheme", q({ type: "url" }), "example.com/x", { valid: true, value: "https://example.com/x" }],
    ["bad url", q({ type: "url" }), "hello", { valid: false, reason: "not_a_url" }],
    ["choice by number", q({ type: "choice", options: ["Yes", "No"] }), "2", { valid: true, value: "No" }],
    ["choice by text (case-insensitive)", q({ type: "choice", options: ["Yes", "No"] }), "yes", { valid: true, value: "Yes" }],
    ["choice by Arabic digit", q({ type: "choice", options: ["نعم", "لا"] }), "١", { valid: true, value: "نعم" }],
    ["choice out of range", q({ type: "choice", options: ["Yes", "No"] }), "3", { valid: false, reason: "not_an_option" }],
  ])("%s", (_n, config, reply, expected) => {
    expect(validateAnswer(config, reply)).toEqual(expected);
  });

  it("null reply is invalid", () => expect(validateAnswer(q({}), null)).toEqual({ valid: false, reason: "empty" }));
});
