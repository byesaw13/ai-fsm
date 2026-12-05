import { describe, expect, it } from "vitest";
import { billableHours, hourlyPriceCents, usesCategoryMaterials } from "../scope";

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

describe("hourly pricing and materials", () => {
  it("prices hourly work at the account's billing rate, not the catalog copy", () => {
    expect(hourlyPriceCents(8500, { hours: 2 })).toBe(17000);
    expect(hourlyPriceCents(8500, {})).toBe(8500);
  });
  it("door hardware (1007) and hourly repair (1018) take no category-wide materials", () => {
    expect(usesCategoryMaterials("1007")).toBe(false);
    expect(usesCategoryMaterials("1018")).toBe(false);
    expect(usesCategoryMaterials("1001")).toBe(true);
    expect(usesCategoryMaterials(null)).toBe(true);
  });
});
