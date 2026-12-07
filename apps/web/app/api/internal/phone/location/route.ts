/**
 * POST /api/internal/phone/location — one event from the business phone.
 * Mode comes from PHONE_LOCATION, not the client. device_id is always dovetails-phone.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { phoneAppAuthorized } from "@/lib/phone-app/ingest";
import { readJsonCapped } from "@/lib/http/body";
import { phoneLocationMode } from "@/lib/location/phone-gate";
import { ingestLocationEvent } from "@/lib/location/ingest-event";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  id: z.string().min(1).max(200),
  kind: z.enum(["vehicle_connect", "vehicle_disconnect", "location_update"]),
  occurred_at: z.string().datetime({ offset: true }),
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
  vehicle_bluetooth: z.string().max(120).nullish(),
}).superRefine((value, ctx) => {
  const isVehicle = value.kind === "vehicle_connect" || value.kind === "vehicle_disconnect";
  if (isVehicle && !value.vehicle_bluetooth) {
    ctx.addIssue({ code: "custom", message: "vehicle_bluetooth required", path: ["vehicle_bluetooth"] });
  }
  if (value.kind === "location_update" && (value.latitude == null || value.longitude == null)) {
    ctx.addIssue({ code: "custom", message: "coordinates required", path: ["latitude"] });
  }
});

export async function POST(req: NextRequest) {
  if (!phoneAppAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const read = await readJsonCapped(req, 16 * 1024);
  if (!read.ok && read.status === 413) {
    return NextResponse.json({ error: "Request too large" }, { status: 413 });
  }
  const parsed = bodySchema.safeParse(read.ok ? read.value : null);
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation failed" }, { status: 400 });
  }
  const mode = phoneLocationMode(process.env.PHONE_LOCATION);
  if (mode === "off") {
    return NextResponse.json({ ok: true, recorded: "off" });
  }
  const event = parsed.data;
  return ingestLocationEvent(
    {
      kind: event.kind,
      occurred_at: event.occurred_at,
      latitude: event.latitude ?? null,
      longitude: event.longitude ?? null,
      vehicle_bluetooth: event.vehicle_bluetooth ?? null,
      device_id: "dovetails-phone",
      external_id: mode === "shadow" ? `shadow:${event.id}` : event.id,
    },
    { recordOnly: mode === "shadow", source: "phone", mode },
  );
}
