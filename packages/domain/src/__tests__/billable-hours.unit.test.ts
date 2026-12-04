import { describe, expect, it } from "vitest";
import { billableHours } from "../scope";

describe("billableHours (hourly services)", () => {
  it("rounds up to the quarter hour", () => {
    expect(billableHours({ hours: 1.1 })).toBe(1.25);
    expect(billableHours({ hours: 2.5 })).toBe(2.5);
    expect(billableHours({ hours: "3" })).toBe(3);
  });
  it("bills one hour minimum, including missing or bad input", () => {
    expect(billableHours({ hours: 0.5 })).toBe(1);
    expect(billableHours({})).toBe(1);
    expect(billableHours({ hours: "lots" })).toBe(1);
    expect(billableHours({ hours: null })).toBe(1);
  });
});
