import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const m = vi.hoisted(() => ({
  ingestLocationEvent: vi.fn(),
}));

vi.mock("@/lib/location/ingest-event", () => ({
  ingestLocationEvent: m.ingestLocationEvent,
}));

process.env.PHONE_APP_KEY = "phone-key";
const location = await import("../location/route");

function req(body: unknown, key = "phone-key") {
  return new NextRequest("http://localhost/api/internal/phone/location", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key },
    body: JSON.stringify(body),
  });
}

const connect = {
  id: "edge-1",
  kind: "vehicle_connect",
  occurred_at: "2026-12-06T15:00:00.000Z",
  vehicle_bluetooth: "00:22:A0:A6:49:0D",
  person: "nick",
  device_id: "not-the-phone",
  external_id: "client-picked",
};

describe("POST /api/internal/phone/location", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.PHONE_LOCATION;
    m.ingestLocationEvent.mockResolvedValue(NextResponse.json({ ok: true }));
  });

  it("refuses a wrong key", async () => {
    const res = await location.POST(req(connect, "wrong"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
    expect(m.ingestLocationEvent).not.toHaveBeenCalled();
  });

  it("records nothing when PHONE_LOCATION is unset", async () => {
    const res = await location.POST(req(connect));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, recorded: "off" });
    expect(m.ingestLocationEvent).not.toHaveBeenCalled();
  });

  it("shadow records only and prefixes the external id", async () => {
    process.env.PHONE_LOCATION = "shadow";
    const res = await location.POST(req(connect));
    expect(res.status).toBe(200);
    expect(m.ingestLocationEvent).toHaveBeenCalledWith(
      {
        kind: "vehicle_connect",
        occurred_at: "2026-12-06T15:00:00.000Z",
        latitude: null,
        longitude: null,
        vehicle_bluetooth: "00:22:A0:A6:49:0D",
        device_id: "dovetails-phone",
        external_id: "shadow:edge-1",
      },
      { recordOnly: true, source: "phone", mode: "shadow" },
    );
  });

  it("live records with the phone id", async () => {
    process.env.PHONE_LOCATION = "live";
    const res = await location.POST(
      req({
        id: "fix-9",
        kind: "location_update",
        occurred_at: "2026-12-06T15:04:00.000Z",
        latitude: 43.071,
        longitude: -70.762,
      }),
    );
    expect(res.status).toBe(200);
    expect(m.ingestLocationEvent).toHaveBeenCalledWith(
      {
        kind: "location_update",
        occurred_at: "2026-12-06T15:04:00.000Z",
        latitude: 43.071,
        longitude: -70.762,
        vehicle_bluetooth: null,
        device_id: "dovetails-phone",
        external_id: "fix-9",
      },
      { recordOnly: false, source: "phone", mode: "live" },
    );
  });

  it("rejects a vehicle connect without bluetooth", async () => {
    process.env.PHONE_LOCATION = "live";
    const res = await location.POST(
      req({ id: "edge-2", kind: "vehicle_connect", occurred_at: "2026-12-06T15:00:00.000Z" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Validation failed" });
    expect(m.ingestLocationEvent).not.toHaveBeenCalled();
  });

  it("rejects a location update without coordinates", async () => {
    process.env.PHONE_LOCATION = "live";
    const res = await location.POST(
      req({ id: "fix-2", kind: "location_update", occurred_at: "2026-12-06T15:04:00Z" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Validation failed" });
    expect(m.ingestLocationEvent).not.toHaveBeenCalled();
  });
});
