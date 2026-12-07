import { describe, expect, it } from "vitest";
import { phoneLocationMode } from "../phone-gate";

describe("phoneLocationMode", () => {
  it("is off unless the env is shadow or live", () => {
    expect(phoneLocationMode(undefined)).toBe("off");
    expect(phoneLocationMode("")).toBe("off");
    expect(phoneLocationMode("nope")).toBe("off");
    expect(phoneLocationMode("shadow")).toBe("shadow");
    expect(phoneLocationMode("LIVE")).toBe("live");
    expect(phoneLocationMode(" live ")).toBe("live");
    expect(phoneLocationMode("Shadow")).toBe("shadow");
  });
});
