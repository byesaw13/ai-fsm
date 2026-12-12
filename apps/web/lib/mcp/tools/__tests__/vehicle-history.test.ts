import { describe, expect, it } from "vitest";
import { addressKey } from "../get-vehicle-history";

describe("addressKey", () => {
  it("matches a geocoded stop label to a short property address", () => {
    expect(addressKey("49 Irving St, Derry, NH 03038, USA")).toBe("49 irving");
    expect(addressKey("49 Irving")).toBe("49 irving");
  });

  it("finds the street behind a business name in a stop label", () => {
    expect(addressKey("The Home Depot, 1111 South Willow Street, Manchester")).toBe("1111 willow");
    expect(addressKey("Lowe's, Route 3, Hooksett")).toBeNull();
  });

  it("skips a direction word and handles ranges and unit marks", () => {
    expect(addressKey("1111 S Willow St, Manchester, NH 03103, USA")).toBe("1111 willow");
    expect(addressKey("12 Londonderry Tpke, Hooksett, NH")).toBe("12 londonderry");
    expect(addressKey("407 NH-125, Brentwood, NH")).toBe("407 nh-125");
    expect(addressKey("41-43 Bowdoin St, Lawrence, MA")).toBe("41 bowdoin");
    expect(addressKey("85L Rockingham Rd, Derry")).toBe("85l rockingham");
    expect(addressKey("55 Crystal Ave #21, Derry")).toBe("55 crystal");
  });

  it("keeps the whole street name so different streets never match", () => {
    expect(addressKey("12 Old Coach Rd")).toBe("12 old coach");
    expect(addressKey("12 Old Derry Rd")).toBe("12 old derry");
    expect(addressKey("35 Old Country Village")).toBe("35 old country village");
  });

  it("has no key without a house number", () => {
    expect(addressKey("Home")).toBeNull();
    expect(addressKey("Home Depot, Salem NH")).toBeNull();
    expect(addressKey(null)).toBeNull();
  });
});
