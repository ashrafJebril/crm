import { describe, expect, it } from "vitest";
import { NEUTRAL_COLOR, bubbleSender } from "./messageSender";

const tx = (en: string) => en;
const team = [
  { id: "u1", name: "Yara", color: "150" },
  { id: "u2", name: "Roaa" },
];

describe("bubbleSender", () => {
  it("names the member who sent it, not the viewer", () => {
    expect(bubbleSender({ from: "human", sentById: "u2" }, team, tx)).toEqual({ name: "Roaa", color: NEUTRAL_COLOR, userId: "u2" });
    expect(bubbleSender({ from: "human", sentById: "u1" }, team, tx)).toEqual({ name: "Yara", color: "150", userId: "u1" });
  });

  it("a removed member reads as a former member once the team loaded", () => {
    expect(bubbleSender({ from: "human", sentById: "gone" }, team, tx).name).toBe("Former member");
    expect(bubbleSender({ from: "human", sentById: "gone" }, null, tx).name).toBe("Team member");
  });

  it("no sender → a neutral label (workflow / campaign when the agent says so)", () => {
    expect(bubbleSender({ from: "human" }, team, tx)).toEqual({ name: "Team", color: NEUTRAL_COLOR, userId: null });
    expect(bubbleSender({ from: "human", agent: "workflow:abc" }, team, tx).name).toBe("Workflow");
    expect(bubbleSender({ from: "human", agent: "campaign" }, team, tx).name).toBe("Campaign");
  });

  it("AI messages are the AI agent", () => {
    expect(bubbleSender({ from: "ai", sentById: "u1" }, team, tx).name).toBe("AI Agent");
  });
});
