import { NextRequest, NextResponse } from "next/server";
import { ingestLocationEvent } from "@/lib/location/ingest-event";

export const dynamic = "force-dynamic";

// TASK-024: ingest endpoint for location transitions from the Home Assistant
// Companion app (bridged via n8n/MQTT). Authenticated by a dedicated internal
// key — the PWA itself cannot produce background location, so this is the feed.
const LOCATION_KEY = process.env.LOCATION_INTERNAL_KEY;

// POST /api/internal/location — record one HA location event, update segments.
export async function POST(req: NextRequest) {
  if (!LOCATION_KEY || req.headers.get("x-api-key") !== LOCATION_KEY) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  return ingestLocationEvent(body);
}
