import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, kindOf, run } from "../events-since";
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
    expect(kindOf({ source: "communication", event_type: "communication.outbound", channel: "sms", visit_type: null })).toBe("text_out");
    expect(kindOf({ source: "communication", event_type: "communication.outbound", channel: "phone", visit_type: null })).toBe("text_out");
    expect(kindOf({ source: "workflow", event_type: "visit.completed", channel: null, visit_type: "sales_walkthrough" })).toBe("walkthrough_closed");
    expect(kindOf({ source: "workflow", event_type: "visit.completed", channel: null, visit_type: "site_visit" })).toBe("walkthrough_closed");
    expect(kindOf({ source: "workflow", event_type: "visit.completed", channel: null, visit_type: "standard" })).toBe("visit_closed");
    expect(kindOf({ source: "attention", event_type: "estimate.declined", channel: null, visit_type: null })).toBe("estimate_responded");
    expect(kindOf({ source: "attention", event_type: "invoice.paid", channel: null, visit_type: null })).toBe("other");
  });
});

describe("events_since run", () => {
  const ctx = { userId: "u", accountId: "a", role: "owner" as const, traceId: "t" };
  const empty = { query: async () => ({ rows: [] }) };

  it("from_start on an empty feed returns a start-of-time cursor, never an empty string", async () => {
    const out = (await run(empty as never, ctx, { from_start: true })) as { events: unknown[]; cursor: string };
    expect(out.events).toEqual([]);
    expect(out.cursor).not.toBe("");
    expect(decodeCursor(out.cursor)).toEqual({
      occurredAt: "1970-01-01T00:00:00.000000Z",
      id: "00000000-0000-0000-0000-000000000000",
    });
  });

  it("an empty page after a cursor keeps that cursor", async () => {
    const c = encodeCursor("2026-11-29T12:00:00.123456Z", "6f1c1d3e-7a4b-4c2d-9e8f-0a1b2c3d4e5f");
    const out = (await run(empty as never, ctx, { cursor: c })) as { cursor: string };
    expect(out.cursor).toBe(c);
  });
});
