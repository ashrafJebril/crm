import { describe, expect, it } from "vitest";
import { chartAxisLabels } from "./chartAxis";

const days = (n: number) =>
  Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10));

describe("chartAxisLabels", () => {
  it("names every day of a week", () => {
    // 1 Nov 2026 is a Sunday.
    expect(chartAxisLabels(days(7))).toEqual(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
  });

  it("shows seven dates across a month, first and last included", () => {
    const labels = chartAxisLabels(days(30));
    expect(labels).toHaveLength(7);
    expect(labels[0]).toBe("1 Nov");
    expect(labels[6]).toBe("30 Nov");
  });

  it("returns nothing before the data arrives", () => {
    expect(chartAxisLabels([])).toEqual([]);
  });
});
