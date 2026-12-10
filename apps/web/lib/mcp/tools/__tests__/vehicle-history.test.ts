import { describe, expect, it } from "vitest";
import { addressKey } from "../get-vehicle-history";

describe("addressKey", () => {
  it("matches a geocoded stop label to a short property address", () => {
    expect(addressKey("49 Irving St, Derry, NH 03038, USA")).toBe("49 irving");
    expect(addressKey("49 Irving")).toBe("49 irving");
  });

  it("skips a direction word and handles ranges and unit marks", () => {
    expect(addressKey("1111 S Willow St, Manchester, NH 03103, USA")).toBe("1111 willow");
    expect(addressKey("41-43 Bowdoin St, Lawrence, MA")).toBe("41 bowdoin");
    expect(addressKey("85L Rockingham Rd, Derry")).toBe("85l rockingham");
    expect(addressKey("55 Crystal Ave #21, Derry")).toBe("55 crystal");
  });

  it("has no key without a house number", () => {
    expect(addressKey("Home")).toBeNull();
    expect(addressKey("Home Depot, Salem NH")).toBeNull();
    expect(addressKey(null)).toBeNull();
  });
});
