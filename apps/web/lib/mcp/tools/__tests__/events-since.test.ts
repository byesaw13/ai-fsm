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

  it("kindOf covers every channel and direction pair", () => {
    const k = (channel: string | null, dir: string) =>
      kindOf({ source: "communication", event_type: `communication.${dir}`, channel, visit_type: null });
    expect(k("sms", "inbound")).toBe("text_in");
    expect(k("sms", "outbound")).toBe("text_out");
    expect(k("phone", "inbound")).toBe("call_in");
    expect(k("phone", "outbound")).toBe("call_out");
    expect(k("email", "inbound")).toBe("email_in");
    expect(k("email", "outbound")).toBe("email_out");
    expect(k("other", "inbound")).toBe("other");
  });

  it("maps sources to kinds", () => {
    expect(kindOf({ source: "communication", event_type: "communication.inbound", channel: "sms", visit_type: null })).toBe("text_in");
    expect(kindOf({ source: "communication", event_type: "communication.inbound", channel: "phone", visit_type: null })).toBe("call_in");
    expect(kindOf({ source: "communication", event_type: "communication.outbound", channel: "sms", visit_type: null })).toBe("text_out");
    expect(kindOf({ source: "communication", event_type: "communication.outbound", channel: "phone", visit_type: null })).toBe("call_out");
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

  it("communication events carry comm; non-communication events do not", async () => {
    const base = { occurred_at: "2026-11-29T12:00:00.000000Z", entity_type: "client", entity_id: "e", visit_type: null };
    const rows = [
      { ...base, id: "1", source: "communication", event_type: "communication.inbound", channel: "email", summary: "hi",
        direction: "inbound", outcome: "received", by_person: false, counterpart_address: "kim@example.com",
        thread_ref: "t1", recipient_address: "nick@mydovetails.com", client_id: null },
      { ...base, id: "2", source: "attention", event_type: "estimate.approved", channel: null, summary: "ok",
        direction: null, outcome: null, by_person: null, counterpart_address: null, thread_ref: null,
        recipient_address: null, client_id: null },
    ];
    const out = (await run({ query: async () => ({ rows }) } as never, ctx, { from_start: true })) as { events: any[] };
    expect(out.events[0].kind).toBe("email_in");
    expect(out.events[0].comm).toEqual({
      channel: "email", direction: "inbound", outcome: "received", byPerson: false,
      counterpart: "kim@example.com", threadRef: "t1", recipient: "nick@mydovetails.com", clientId: null,
    });
    expect(out.events[1].comm).toBeUndefined();
  });

  it("an inbound row reports byPerson false even when initiated_by is set", async () => {
    const calls: string[] = [];
    const exec = { query: async (sql: string) => { calls.push(sql); return { rows: [] }; } };
    await run(exec as never, ctx, { from_start: true });
    expect(calls[0]).toContain("c.direction = 'outbound' AND c.initiated_by IS NOT NULL AND NOT c.is_automated)");
    expect(calls[0]).toContain("c.thread_ref IS NOT NULL");
  });

  it("communications page and settle on logged_at, and report created_at as the real time", async () => {
    const calls: string[] = [];
    const exec = { query: async (sql: string) => { calls.push(sql); return { rows: [] }; } };
    await run(exec as never, ctx, { from_start: true });
    expect(calls[0]).toMatch(/SELECT c\.id, c\.logged_at, c\.created_at,/);
  });

  it("each event carries the real time in `at`, next to the cursor key occurredAt", async () => {
    const rows = [
      { id: "1", occurred_at: "2026-12-01T15:00:00.000000Z", at: "2026-11-30T09:00:00.000000Z", source: "communication",
        event_type: "communication.inbound", channel: "email", summary: "late mail", entity_type: "communication",
        entity_id: "1", visit_type: null, direction: "inbound", outcome: "received", by_person: false,
        counterpart_address: "kim@example.com", thread_ref: "t1", recipient_address: null, client_id: null },
    ];
    const out = (await run({ query: async () => ({ rows }) } as never, ctx, { from_start: true })) as { events: any[] };
    expect(out.events[0].occurredAt).toBe("2026-12-01T15:00:00.000000Z");
    expect(out.events[0].at).toBe("2026-11-30T09:00:00.000000Z");
  });
});
