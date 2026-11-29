import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, kindOf } from "../events-since";
import { ToolUserError } from "../types";

describe("events_since helpers", () => {
  it("round-trips an opaque cursor and rejects junk", () => {
    const c = encodeCursor("2026-11-29T12:00:00.123456Z", "6f1c1d3e-7a4b-4c2d-9e8f-0a1b2c3d4e5f");
    expect(c).not.toContain("|");
    expect(decodeCursor(c)).toEqual({ occurredAt: "2026-11-29T12:00:00.123456Z", id: "6f1c1d3e-7a4b-4c2d-9e8f-0a1b2c3d4e5f" });
    expect(() => decodeCursor("nope")).toThrow(ToolUserError);
    expect(() => decodeCursor(Buffer.from("2026-01-01|not-a-uuid").toString("base64url"))).toThrow(ToolUserError);
  });

  it("maps sources to kinds", () => {
    expect(kindOf({ source: "communication", event_type: "communication.inbound", channel: "sms", visit_type: null })).toBe("text_in");
    expect(kindOf({ source: "communication", event_type: "communication.inbound", channel: "phone", visit_type: null })).toBe("other");
    expect(kindOf({ source: "workflow", event_type: "visit.completed", channel: null, visit_type: "sales_walkthrough" })).toBe("walkthrough_closed");
    expect(kindOf({ source: "workflow", event_type: "visit.completed", channel: null, visit_type: "site_visit" })).toBe("walkthrough_closed");
    expect(kindOf({ source: "workflow", event_type: "visit.completed", channel: null, visit_type: "standard" })).toBe("visit_closed");
    expect(kindOf({ source: "attention", event_type: "estimate.declined", channel: null, visit_type: null })).toBe("estimate_responded");
    expect(kindOf({ source: "attention", event_type: "invoice.paid", channel: null, visit_type: null })).toBe("other");
  });
});
